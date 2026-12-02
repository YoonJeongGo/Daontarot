// Isolated subset with public catalog SQL. Unrelated flash and vacation projections are empty fixtures.
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { CounselorPage } from "@/lib/catalog.types";

let db: PGlite;
beforeAll(async () => {
  db = await createBookingDb();
  for (const name of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027050000_reference_catalog_extensions.sql",
    "20261029010000_reference_benefits_ledger.sql",
    "20261029040000_reference_benefit_gifts.sql",
  ]) {
    await db.exec(migrationSql(name));
  }
  await db.exec(
    "CREATE FUNCTION private.trial_flash_public_rows(uuid) RETURNS TABLE(card jsonb,phase text,ends_at timestamptz,id uuid) LANGUAGE sql AS $$SELECT NULL::jsonb,NULL::text,NULL::timestamptz,NULL::uuid WHERE false$$",
  );
  await db.exec(
    "CREATE FUNCTION private.catalog_vacation_json(uuid,timestamptz) RETURNS jsonb LANGUAGE sql AS $$SELECT NULL::jsonb$$",
  );
  for (const name of [
    "20261030040000_reference_counselor_coupons.sql",
    "20261102010000_catalog_discovery_filters.sql",
    "20261103020000_catalog_consulted_filter.sql",
    "20261130070000_catalog_note_filter.sql",
  ])
    await db.exec(migrationSql(name));
});
afterAll(async () => {
  await db?.close();
});
it("filters before paging, keeps personal history private and removes withdrawn or inactive public claims", async () => {
  const list = async (query: Record<string, unknown>, actor: string | null = null) => {
    const fn = actor ? "list_my_catalog_counselors" : "list_catalog_counselors";
    return (
      (await asUser(db, actor, `select public.${fn}('${JSON.stringify(query)}'::jsonb) r`))
        .rows[0] as { r: CounselorPage }
    ).r;
  };
  expect(await list({ noteSupport: true })).toMatchObject({
    noteFilterAvailable: false,
    items: [],
    total: 0,
  });
  const publish = (actor: string | null, id: string, revision: number, value: boolean) =>
    asUser(db, actor, `select public.set_catalog_note_listing('${id}',${revision},${value}) r`);
  await expect(publish(IDS.admin, IDS.tarotistId, 0, true)).rejects.toThrow(
    "Counselor management access required",
  );
  await db.query("insert into private.catalog_note_providers(counselor_id) values ($1),($2)", [
    IDS.tarotistId,
    IDS.otherTarotistId,
  ]);
  for (const actor of [IDS.customerA, IDS.unrelatedTarotist])
    await expect(publish(actor, IDS.tarotistId, 0, true)).rejects.toThrow(
      "Counselor management access required",
    );
  await expect(publish(null, IDS.tarotistId, 0, true)).rejects.toThrow(/permission denied/);
  const first = await publish(IDS.tarotist, IDS.tarotistId, 0, true);
  expect(first.rows[0]).toMatchObject({
    r: { published: true, revision: 1, actorId: IDS.tarotist },
  });
  expect((await publish(IDS.tarotist, IDS.tarotistId, 0, true)).rows).toEqual(first.rows);
  await expect(publish(IDS.tarotist, IDS.tarotistId, 0, false)).rejects.toThrow("Profile changed");
  const filtered = await list({ noteSupport: true, size: 1 });
  expect(filtered).toMatchObject({
    noteFilterAvailable: true,
    total: 1,
    items: [{ id: IDS.tarotistId, noteSupport: true }],
  });
  expect(await list({ noteSupport: true, page: 2, size: 1 })).toMatchObject({
    total: 1,
    items: [],
  });
  expect(await list({ noteSupport: true }, IDS.customerB)).toMatchObject({ total: 0, items: [] });
  expect((await list({ noteSupport: false })).total).toBeGreaterThan(1);
  await expect(list({ noteSupport: "true" })).rejects.toThrow("Invalid catalog query");
  for (const actor of [null, IDS.customerA, IDS.tarotist, IDS.admin]) {
    await expect(asUser(db, actor, "select * from private.catalog_note_providers")).rejects.toThrow(
      /permission denied/,
    );
  }
  await db.query("update public.tarotists set is_active=false where id=$1", [IDS.tarotistId]);
  expect(await list({ noteSupport: true })).toMatchObject({ noteFilterAvailable: false, total: 0 });
  expect((await publish(IDS.admin, IDS.tarotistId, 1, false)).rows[0]).toMatchObject({
    r: { published: false, revision: 2 },
  });
  await db.query("update public.tarotists set is_active=true where id=$1", [IDS.tarotistId]);
  expect(await list({ noteSupport: true })).toMatchObject({ noteFilterAvailable: false, total: 0 });
});
