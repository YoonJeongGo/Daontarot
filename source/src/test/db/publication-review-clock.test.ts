// Actual PostgreSQL subset execution. Official Auth/native evidence is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
type View = {
  active: boolean;
  revision: number;
  reviewToken: string;
  profile: { trialFlash: { serverTime: string }; introduction: string };
};
async function rpc<T>(actor: string, name: string, args: string) {
  return ((await asUser(db, actor, `SELECT public.${name}(${args}) value`)).rows[0] as { value: T })
    .value;
}
const get = () => rpc<View>(IDS.admin, "publication_get", q(IDS.tarotistId));
const change = (v: View, active: boolean, actor = IDS.admin) =>
  rpc<View>(
    actor,
    "publication_set_state",
    `${q(IDS.tarotistId)},${active},${v.revision},${q(v.reviewToken)},'합성 공개 설정 확인',true,${q(randomUUID())}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027050000_reference_catalog_extensions.sql",
    "20261027100000_reference_onboarding.sql",
    "20261028010000_reference_publication.sql",
  ])
    await db.exec(migrationSql(file));
  const notifications = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    notifications.slice(
      notifications.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      notifications.indexOf("-- Closed vocabulary"),
    ),
  );
  await db.exec(migrationSql("20261029070000_reference_counselor_subscriptions.sql"));
  await db.exec(
    "CREATE TABLE private.benefit_test_participants(user_id uuid PRIMARY KEY REFERENCES auth.users(id))",
  );
  for (const file of [
    "20261029130000_reference_trial_flash_inventory.sql",
    "20261029160000_trial_flash_participant_scope.sql",
    "20261029170000_trial_flash_list_record_scope.sql",
    "20261030020000_reference_trial_flash_discovery.sql",
  ])
    await db.exec(migrationSql(file));
  await db.exec(
    `UPDATE private.trial_flash_settings SET allow_test=true; INSERT INTO private.trial_flash_participants VALUES('${IDS.tarotist}'),('${IDS.admin}'); INSERT INTO private.catalog_profiles(counselor_id,introduction,updated_by) VALUES('${IDS.tarotistId}','검토할 공개 소개','${IDS.tarotist}')`,
  );
  const created = await rpc<{ sale: { id: string; revision: number } }>(
    IDS.tarotist,
    "trial_flash_save",
    `null,null,'${IDS.tarotistId}','합성 예정 특가',clock_timestamp()+interval '1 hour',clock_timestamp()+interval '1 day',1200,2,1,15,0,${q(randomUUID())}`,
  );
  await rpc(
    IDS.tarotist,
    "trial_flash_publish",
    `${q(created.sale.id)},true,${created.sale.revision},${q(randomUUID())}`,
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("publication confirmation and a changing trial countdown clock", () => {
  it("reproduces the original real SQL conflict, then excludes only serverTime and allows normal publication", async () => {
    const first = await get(),
      second = await get();
    expect(first.profile.trialFlash.serverTime).not.toBe(second.profile.trialFlash.serverTime);
    expect(first.reviewToken).not.toBe(second.reviewToken);
    await expect(change(second, false)).rejects.toThrow("PUBLICATION_CONFLICT");
    expect((await get()).active).toBe(true);
    await db.exec(migrationSql("20261030080000_publication_review_clock.sql"));
    const stableA = await get(),
      stableB = await get();
    expect(stableA.profile.trialFlash.serverTime).not.toBe(stableB.profile.trialFlash.serverTime);
    expect(stableA.reviewToken).toBe(stableB.reviewToken);
    expect((await change(stableA, false)).active).toBe(false);
    const inactive = await get();
    expect((await change(inactive, true)).active).toBe(true);
  });
  it("still rejects stale content, price, schedule and publication revisions", async () => {
    const content = await get();
    await db.exec(
      `UPDATE private.catalog_profiles SET introduction='변경한 공개 소개',revision=revision+1 WHERE counselor_id='${IDS.tarotistId}'`,
    );
    await expect(change(content, false)).rejects.toThrow("PUBLICATION_CONFLICT");
    const price = await get();
    await db.exec(
      `UPDATE public.tarotists SET price_30min=price_30min+1000 WHERE id='${IDS.tarotistId}'`,
    );
    await expect(change(price, false)).rejects.toThrow("PUBLICATION_CONFLICT");
    const schedule = await get();
    await db.exec(
      `INSERT INTO public.tarotist_schedule_exceptions(id,tarotist_id,schedule_date,kind,slot_duration_min,reason,updated_by) VALUES('${randomUUID()}','${IDS.tarotistId}',CURRENT_DATE+3,'closed',30,'합성 일정 변경','${IDS.tarotist}')`,
    );
    await expect(change(schedule, false)).rejects.toThrow("PUBLICATION_CONFLICT");
    const revision = await get();
    await change(revision, false);
    await expect(change(revision, true)).rejects.toThrow("PUBLICATION_CONFLICT");
    await change(await get(), true);
  });
  it("retains stock and price changes in the token and forbids non-admin changes", async () => {
    const before = await get();
    await db.exec(
      `UPDATE private.trial_flash_sales SET trial_price=trial_price+1 WHERE counselor_id='${IDS.tarotistId}'`,
    );
    const after = await get();
    expect(after.reviewToken).not.toBe(before.reviewToken);
    await expect(change(before, false)).rejects.toThrow("PUBLICATION_CONFLICT");
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.ops])
      await expect(change(after, false, actor)).rejects.toThrow("PUBLICATION_FORBIDDEN");
    const definition = (
      await db.query<{ body: string }>(
        "SELECT pg_get_functiondef('public.publication_get(uuid)'::regprocedure) body",
      )
    ).rows[0].body;
    expect(definition).toContain("preview #- '{trialFlash,serverTime}'");
    expect(definition).not.toContain("preview - 'trialFlash'");
  });
});
