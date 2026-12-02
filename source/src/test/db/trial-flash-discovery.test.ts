// Explicit PGlite subset. Injected expiry/fixtures are not actual cron/Auth proof.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import type { TrialFlashPublicPage, TrialFlashPublicSale } from "@/lib/trial-flash";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`,
  token = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return ((await asUser(db, actor, `SELECT public.${name}(${args}) value`)).rows[0] as { value: T })
    .value;
}
type Sale = { id: string; revision: number };
async function sale(stock = 1) {
  const result = await rpc<{ sale: Sale }>(
    IDS.tarotist,
    "trial_flash_save",
    `null,null,'${IDS.tarotistId}','합성 공개 특가',now()+interval '1 minute',now()+interval '1 day',1200,${stock},2,2,0,${token()}`,
  );
  await db.exec(
    `UPDATE private.trial_flash_sales SET starts_at=now()-interval '1 minute' WHERE id=${q(result.sale.id)}`,
  );
  return (
    await rpc<{ sale: Sale }>(
      IDS.tarotist,
      "trial_flash_publish",
      `${q(result.sale.id)},true,${result.sale.revision},${token()}`,
    )
  ).sale;
}
const get = (id: string) =>
  rpc<{ sale: TrialFlashPublicSale; serverTime: string }>(
    null,
    "get_public_trial_flash_sale",
    q(id),
  );
const browse = (page = 1) =>
  rpc<TrialFlashPublicPage>(null, "browse_trial_flash_sales", String(page));
const claim = async (s: Sale) =>
  (
    await rpc<{ claim: { id: string; revision: number } }>(
      IDS.customerA,
      "trial_flash_claim",
      `${q(s.id)},1,${token()}`,
    )
  ).claim;
const cancel = (c: { id: string; revision: number }) =>
  rpc(IDS.customerA, "trial_flash_cancel", `${q(c.id)},${c.revision},${token()}`);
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
    `UPDATE private.trial_flash_settings SET allow_test=true;INSERT INTO private.trial_flash_participants VALUES('${IDS.customerA}'),('${IDS.tarotist}'),('${IDS.admin}');INSERT INTO private.benefit_test_participants VALUES('${IDS.customerA}')`,
  );
  await rpc(
    IDS.customerA,
    "counselor_subscription_set",
    `${q(IDS.tarotistId)},'flash_trial',true,0,${token()}`,
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("public trial discovery and withdrawal boundaries", () => {
  it("serializes reviewed admin publication before counselor row locks and keeps caller checks", async () => {
    const definition = (
      await db.query<{ body: string }>(
        `SELECT pg_get_functiondef('public.publication_set_state(uuid,boolean,integer,text,text,boolean,uuid)'::regprocedure) body`,
      )
    ).rows[0].body;
    expect(definition.indexOf("trial-flash-inventory")).toBeLessThan(
      definition.indexOf("private.lock_tarotist_booking_policy"),
    );
    expect(definition.indexOf("trial-flash-inventory")).toBeLessThan(
      definition.indexOf("FROM public.tarotists WHERE id=_counselor_id FOR UPDATE"),
    );
    const view = await rpc<{ revision: number; reviewToken: string }>(
      IDS.admin,
      "publication_get",
      q(IDS.tarotistId),
    );
    await expect(
      rpc(
        IDS.customerA,
        "publication_set_state",
        `${q(IDS.tarotistId)},false,${view.revision},${q(view.reviewToken)},'합성 비공개 검사',true,${token()}`,
      ),
    ).rejects.toThrow("PUBLICATION_FORBIDDEN");
    const result = await rpc<{ active: boolean }>(
      IDS.admin,
      "publication_set_state",
      `${q(IDS.tarotistId)},false,${view.revision},${q(view.reviewToken)},'합성 비공개 검사',true,${token()}`,
    );
    expect(result.active).toBe(false);
    await db.exec(`UPDATE public.tarotists SET is_active=true WHERE id='${IDS.tarotistId}'`);
  });
  it("publishes only minimal sale/counselor data without adding trial participants or anonymous writes", async () => {
    const s = await sale();
    const before = (
      await db.query(
        "SELECT (SELECT count(*) FROM private.trial_flash_requests)::int requests,(SELECT count(*) FROM private.trial_flash_audit)::int audit",
      )
    ).rows;
    const result = await get(s.id);
    expect(Object.keys(result.sale).sort()).toEqual(
      [
        "id",
        "counselorId",
        "counselorName",
        "title",
        "photoUrl",
        "fields",
        "reviewCount",
        "productCode",
        "method",
        "durationMin",
        "startsAt",
        "endsAt",
        "referencePrice",
        "trialPrice",
        "discountPercent",
        "remaining",
        "phase",
        "testMode",
      ].sort(),
    );
    expect(result.sale).toMatchObject({
      phase: "available",
      remaining: 1,
      productCode: "booking_30",
      testMode: true,
      fields: ["tarot"],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /actorId|ownerId|createdBy|holdMinutes|perUserLimit|seriesId|payload|requestId/,
    );
    expect(
      (
        await db.query(
          "SELECT (SELECT count(*) FROM private.trial_flash_requests)::int requests,(SELECT count(*) FROM private.trial_flash_audit)::int audit",
        )
      ).rows,
    ).toEqual(before);
    await expect(rpc(null, "trial_flash_claim", `${q(s.id)},1,${token()}`)).rejects.toThrow();
    await expect(
      rpc(IDS.customerB, "trial_flash_claim", `${q(s.id)},1,${token()}`),
    ).rejects.toThrow("FLASH_UNAVAILABLE");
    await expect(asUser(db, null, "SELECT * FROM private.trial_flash_claims")).rejects.toThrow(
      /permission/,
    );
  });
  it("hides stopped, inactive and globally disabled sales from both detail and count", async () => {
    const s = await sale(),
      initial = (await browse()).total;
    await rpc(IDS.tarotist, "trial_flash_publish", `${q(s.id)},false,${s.revision},${token()}`);
    await expect(get(s.id)).rejects.toThrow("FLASH_UNAVAILABLE");
    expect((await browse()).total).toBe(initial - 1);
    const active = await sale();
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    await expect(get(active.id)).rejects.toThrow("FLASH_UNAVAILABLE");
    expect((await browse()).total).toBe(0);
    await db.exec(
      `UPDATE public.tarotists SET is_active=true WHERE id='${IDS.tarotistId}';UPDATE private.trial_flash_settings SET allow_test=false`,
    );
    expect((await browse()).total).toBe(0);
    await expect(get(active.id)).rejects.toThrow("FLASH_UNAVAILABLE");
    await db.exec("UPDATE private.trial_flash_settings SET allow_test=true");
  });
  it("counts only visible actual reviews and does not invent a reference discount after base price changes", async () => {
    const s = await sale();
    await seedBooking(db, { id: randomUUID() });
    const booking = (
      (
        await db.query(
          `SELECT id FROM public.bookings WHERE user_id='${IDS.customerA}' ORDER BY created_at DESC LIMIT 1`,
        )
      ).rows[0] as { id: string }
    ).id;
    await db.exec(
      `INSERT INTO private.consultation_reviews(booking_id,customer_id,tarotist_id,rating,body) VALUES('${booking}','${IDS.customerA}','${IDS.tarotistId}',4,'개인정보 없는 합성 후기')`,
    );
    expect((await get(s.id)).sale.reviewCount).toBe(1);
    await db.exec(
      `UPDATE private.consultation_reviews SET hidden_at=now(),hidden_reason='합성 숨김 검사' WHERE booking_id='${booking}'`,
    );
    expect((await get(s.id)).sale.reviewCount).toBe(0);
    const old = (await get(s.id)).sale.referencePrice!;
    expect((await get(s.id)).sale.discountPercent).toBe(Math.floor(((old - 1200) * 100) / old));
    await db.exec(
      `UPDATE public.tarotists SET price_30min=${old + 1000} WHERE id='${IDS.tarotistId}'`,
    );
    expect((await get(s.id)).sale).toMatchObject({
      referencePrice: null,
      discountPercent: null,
      trialPrice: 1200,
    });
    await db.exec(`UPDATE public.tarotists SET price_30min=${old} WHERE id='${IDS.tarotistId}'`);
  });
  it("uses database time and active holds without anonymous expiry mutations", async () => {
    const s = await sale(),
      c = await claim(s);
    expect((await get(s.id)).sale.phase).toBe("sold_out");
    // Time injection only in this documented subset test.
    await db.exec(
      `UPDATE private.trial_flash_claims SET expires_at=now()-interval '1 second' WHERE id='${c.id}'`,
    );
    expect((await get(s.id)).sale).toMatchObject({ phase: "available", remaining: 1 });
    expect(
      (await db.query(`SELECT status FROM private.trial_flash_claims WHERE id='${c.id}'`)).rows[0],
    ).toEqual({ status: "held" });
    await db.exec(
      `UPDATE private.trial_flash_sales SET ends_at=now()-interval '1 second' WHERE id='${s.id}'`,
    );
    expect((await get(s.id)).sale.phase).toBe("ended");
  });
  it("surfaces the same public trial summary on counselor search cards", async () => {
    const s = await sale(3);
    const card = await rpc<{ trialFlash: TrialFlashPublicSale }>(
      null,
      "get_catalog_counselor",
      `'${IDS.tarotistId}'`,
    );
    expect(card.trialFlash.productCode).toBe("booking_30");
    expect(card.trialFlash.counselorId).toBe(IDS.tarotistId);
    expect((await get(card.trialFlash.id)).sale.trialPrice).toBe(card.trialFlash.trialPrice);
    expect((await browse()).items.some((item) => item.id === s.id)).toBe(true);
  });
  it("suppresses pending events immediately on stop and never revives them on same-round republish", async () => {
    const s = await sale(),
      c = await claim(s);
    await cancel(c);
    expect(
      (
        await db.query(
          `SELECT suppressed,processed_at IS NULL pending FROM private.trial_flash_reopen_events WHERE sale_id='${s.id}'`,
        )
      ).rows,
    ).toEqual([{ suppressed: false, pending: true }]);
    const stopped = (
      await rpc<{ sale: Sale }>(
        IDS.tarotist,
        "trial_flash_publish",
        `${q(s.id)},false,${s.revision},${token()}`,
      )
    ).sale;
    expect(
      (
        await db.query(
          `SELECT suppressed,processed_at IS NULL pending FROM private.trial_flash_reopen_events WHERE sale_id='${s.id}'`,
        )
      ).rows,
    ).toEqual([{ suppressed: true, pending: false }]);
    await rpc(
      IDS.tarotist,
      "trial_flash_publish",
      `${q(s.id)},true,${stopped.revision},${token()}`,
    );
    await db.query("SELECT private.process_trial_flash_sales()");
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_deliveries d JOIN private.trial_flash_reopen_events e ON e.id=d.event_id WHERE e.sale_id='${s.id}'`,
        )
      ).rows[0],
    ).toEqual({ n: 0 });
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_reopen_events WHERE sale_id='${s.id}'`,
        )
      ).rows[0],
    ).toEqual({ n: 1 });
  });
  it("suppresses pending events when the counselor is hidden even if restored before dispatch", async () => {
    const s = await sale(),
      c = await claim(s);
    await cancel(c);
    await db.exec(
      `UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}';UPDATE public.tarotists SET is_active=true WHERE id='${IDS.tarotistId}';SELECT private.process_trial_flash_sales()`,
    );
    expect(
      (
        await db.query(
          `SELECT suppressed,processed_at IS NOT NULL processed FROM private.trial_flash_reopen_events WHERE sale_id='${s.id}'`,
        )
      ).rows,
    ).toEqual([{ suppressed: true, processed: true }]);
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_deliveries d JOIN private.trial_flash_reopen_events e ON e.id=d.event_id WHERE e.sale_id='${s.id}'`,
        )
      ).rows[0],
    ).toEqual({ n: 0 });
  });
  it("keeps sold-out stopped hidden stock restoration distinct from a new round alert", async () => {
    const s = await sale(),
      c = await claim(s);
    expect((await get(s.id)).sale.phase).toBe("sold_out");
    const stopped = (
      await rpc<{ sale: Sale }>(
        IDS.tarotist,
        "trial_flash_publish",
        `${q(s.id)},false,${s.revision},${token()}`,
      )
    ).sale;
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    await cancel(c);
    await db.exec(`UPDATE public.tarotists SET is_active=true WHERE id='${IDS.tarotistId}'`);
    await rpc(
      IDS.tarotist,
      "trial_flash_publish",
      `${q(s.id)},true,${stopped.revision},${token()}`,
    );
    expect((await get(s.id)).sale).toMatchObject({ phase: "available", remaining: 1 });
    await db.query("SELECT private.process_trial_flash_sales()");
    await db.query("SELECT private.process_trial_flash_sales()");
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_reopen_events WHERE sale_id='${s.id}'`,
        )
      ).rows[0],
    ).toEqual({ n: 0 });
  });
});
