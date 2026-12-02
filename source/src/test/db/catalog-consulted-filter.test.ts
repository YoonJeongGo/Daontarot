// Disposable PGlite fixture with synthetic Auth and historical booking rows.
// Fixture loading is not a normal booking/payment/completion workflow or real Auth proof.
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CounselorPage } from "@/lib/catalog.types";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
type PersonalPage = CounselorPage & { actorId: string };
const id = (index: number) => `20000000-0000-4000-a000-${String(index).padStart(12, "0")}`;
const booking = (index: number) => `30000000-0000-4000-a000-${String(index).padStart(12, "0")}`;
const q = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const expectedA = [...Array.from({ length: 14 }, (_, i) => id(i + 1)), id(23), id(24), id(25)];
let originalFunctions: unknown, originalData: unknown, publicBaseline: CounselorPage;
const functions = () =>
  db.query(
    "SELECT p.oid::regprocedure::text name,p.proowner,p.prosecdef,p.provolatile,p.proconfig,p.proacl,p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') AND p.proname<>'list_my_catalog_counselors' ORDER BY name",
  );
const data = () =>
  db.query(
    "SELECT 'bookings' name,md5(COALESCE(jsonb_agg(to_jsonb(b) ORDER BY id)::text,'')) fingerprint FROM public.bookings b UNION ALL SELECT 'tarotists',md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM public.tarotists t UNION ALL SELECT 'catalog_profiles',md5(COALESCE(jsonb_agg(to_jsonb(p) ORDER BY counselor_id)::text,'')) FROM private.catalog_profiles p ORDER BY name",
  );
const personal = async (query: unknown = {}, actor: string | null = IDS.customerA) =>
  (
    (await asUser(db, actor, `SELECT public.list_my_catalog_counselors(${q(query)}) result`))
      .rows[0] as { result: PersonalPage }
  ).result;
const publicList = async (query: unknown = {}) =>
  (
    (await asUser(db, null, `SELECT public.list_catalog_counselors(${q(query)}) result`))
      .rows[0] as { result: CounselorPage }
  ).result;

beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027050000_reference_catalog_extensions.sql",
    "20261102010000_catalog_discovery_filters.sql",
  ])
    await db.exec(migrationSql(file));
  await db.exec("UPDATE public.tarotists SET is_active=false");
  for (let index = 1; index <= 26; index++) {
    await db.query(
      "INSERT INTO public.tarotists(id,user_id,slug,name,title,specialty,price_30min,is_active,created_at) VALUES($1,$2,$3,$4,'합성 소개','합성 상담',$5,$6,now()-$7::integer*interval '1 day')",
      [
        id(index),
        index === 21 ? IDS.customerA : IDS.tarotist,
        `consulted-${index}`,
        `합성 ${String(Math.ceil(index / 2)).padStart(2, "0")}`,
        Math.ceil(index / 2) * 1000,
        index !== 22,
        Math.ceil(index / 2),
      ],
    );
    await db.query(
      "INSERT INTO private.catalog_profiles(counselor_id,region,concern_tags,updated_by) VALUES($1,$2,$3,$4)",
      [id(index), index <= 12 ? "서울" : "부산", index % 2 ? ["진로"] : ["관계"], IDS.admin],
    );
  }
  await db.query(
    "INSERT INTO private.tarotist_presence_sessions(session_id,user_id,tarotist_id,state,heartbeat_at) VALUES(gen_random_uuid(),$1,$2,'online',now()+interval '1 hour')",
    [IDS.tarotist, id(7)],
  );
  // Controlled fixture bootstrap only, before reads under the fully enabled guards.
  // No production SQL or runtime configuration is edited to admit these histories.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  try {
    for (let index = 1; index <= 25; index++) {
      await db.query(
        "INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at) VALUES($1,$2,$3,current_date+$4::integer,'10:00',30,30000,1,$5::public.booking_status,$6::public.payment_status,$7,CASE WHEN $8::boolean THEN NULL ELSE now()-$9::integer*interval '1 day' END)",
        [
          booking(index),
          index === 15 ? IDS.customerB : IDS.customerA,
          id(index),
          index === 20 ? 100 : index === 24 ? -1000 : -30 - index,
          index === 18 ? "confirmed" : index === 19 ? "cancelled" : "completed",
          index === 25 ? "refunded" : "paid",
          index === 16 ? "simulation" : index === 17 ? "provider_test" : "live",
          index === 23,
          index === 24 ? 1000 : 1,
        ],
      );
    }
    await db.query(
      "INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment) VALUES($1,$2,$3,current_date-200,'10:00',30,30000,1,'completed','paid','live')",
      [booking(99), IDS.customerA, id(1)],
    );
  } finally {
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  }
  publicBaseline = await publicList();
  originalFunctions = (await functions()).rows;
  originalData = (await data()).rows;
  await db.exec(migrationSql("20261103020000_catalog_consulted_filter.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("caller-owned completed-consultation catalog SQL", () => {
  it("adds one authenticated-only RPC without changing existing function security, data or public results", async () => {
    expect((await functions()).rows).toEqual(originalFunctions);
    expect((await data()).rows).toEqual(originalData);
    expect(await publicList()).toEqual(publicBaseline);
    const grants = (
      await db.query(
        "SELECT has_function_privilege('anon','public.list_my_catalog_counselors(jsonb)','EXECUTE') anon,has_function_privilege('authenticated','public.list_my_catalog_counselors(jsonb)','EXECUTE') caller,has_function_privilege('service_role','public.list_my_catalog_counselors(jsonb)','EXECUTE') service",
      )
    ).rows[0];
    expect(grants).toEqual({ anon: false, caller: true, service: false });
  });
  it("requires caller authentication and rejects an injected owner or private boolean in the public query", async () => {
    await expect(personal({}, null)).rejects.toThrow();
    await db.exec(
      "BEGIN;SET LOCAL ROLE authenticated;SELECT set_config('request.jwt.claim.sub','',true)",
    );
    try {
      await expect(db.query("SELECT public.list_my_catalog_counselors('{}')")).rejects.toThrow(
        "CATALOG_AUTH_REQUIRED",
      );
    } finally {
      await db.exec("ROLLBACK");
    }
    for (const query of [{ userId: IDS.customerB }, { actorId: IDS.admin }, { consulted: true }])
      await expect(personal(query)).rejects.toThrow("Invalid catalog query");
    await expect(publicList({ consulted: true })).rejects.toThrow("Invalid catalog query");
  });
  it("returns only own completed live elapsed consultations, excluding self-booking and inactive counselors", async () => {
    const page = await personal({ size: 24 });
    expect(page.actorId).toBe(IDS.customerA);
    expect(page.total).toBe(17);
    expect(page.items.map((c) => c.id).sort()).toEqual([...expectedA].sort());
    expect(new Set(page.items.map((c) => c.id)).size).toBe(page.total);
    expect(page.regions).toEqual(["부산", "서울"]);
  });
  it("keeps unknown historical completion timestamps, old history and recorded refunded completed consultations", async () => {
    const ids = (await personal({ size: 24 })).items.map((c) => c.id);
    expect(ids).toContain(id(23));
    expect(ids).toContain(id(24));
    expect(ids).toContain(id(25));
    expect(ids).not.toContain(id(16));
    expect(ids).not.toContain(id(17));
    expect(ids).not.toContain(id(18));
    expect(ids).not.toContain(id(19));
    expect(ids).not.toContain(id(20));
    expect(ids).not.toContain(id(21));
    expect(ids).not.toContain(id(22));
  });
  it("scopes each valid actor independently and never gives admins another customer's history", async () => {
    expect((await personal({}, IDS.customerB)).items.map((c) => c.id)).toEqual([id(15)]);
    for (const actor of [IDS.admin, IDS.ops, IDS.tarotist, IDS.unrelatedTarotist])
      expect(await personal({}, actor)).toMatchObject({
        actorId: actor,
        items: [],
        total: 0,
        regions: [],
        concerns: [],
      });
  });
  it.each(["name", "newest", "price_asc", "reviews", "rating"])(
    "keeps public %s ordering while filtering before actual pagination",
    async (sort) => {
      const publicPage1 = await publicList({ sort, size: 24 }),
        publicPage2 = await publicList({ sort, size: 24, page: 2 });
      const expected = [...publicPage1.items, ...publicPage2.items].filter((c) =>
        expectedA.includes(c.id),
      );
      const first = await personal({ sort }),
        second = await personal({ sort, page: 2 });
      expect(first.total).toBe(17);
      expect(first.items).toHaveLength(12);
      expect(second.items).toHaveLength(5);
      expect([...first.items, ...second.items]).toEqual(expected);
      expect(new Set([...first.items, ...second.items].map((c) => c.id)).size).toBe(17);
      expect(await personal({ sort })).toEqual(first);
    },
  );
  it("reuses exact region/concern/query/online/field/method conditions before totals", async () => {
    const combined = await personal({
      query: "합성",
      region: "서울",
      concern: "진로",
      field: "tarot",
      method: "booking",
      online: true,
    });
    expect(combined.items.map((c) => c.id)).toEqual([id(7)]);
    expect(combined.total).toBe(1);
    expect((await personal({ region: "서" })).total).toBe(0);
    expect((await personal({ concern: "진" })).total).toBe(0);
    expect((await personal({ query: "없는상담사" })).total).toBe(0);
    expect((await personal({ coupons: true })).total).toBe(0);
    expect((await personal({ page: 1000 })).items).toEqual([]);
  });
  it.each([
    null,
    [],
    { page: 0 },
    { size: 25 },
    { page: "1" },
    { today: "true" },
    { online: null },
    { region: "x".repeat(41) },
    { sort: "private" },
    { field: "shaman" },
  ])("rejects malformed query %j instead of weakening public validation", async (query) => {
    await expect(personal(query)).rejects.toThrow();
  });
  it("returns only existing public cards and caller identity, no booking IDs/status/payment evidence", async () => {
    const result = await personal({ size: 24 });
    const text = JSON.stringify(result);
    expect(text).not.toContain(IDS.customerB);
    expect(text).not.toContain(booking(1));
    expect(text).not.toContain("payment_environment");
    expect(text).not.toContain("completed_at");
    expect(text).not.toContain("confirmation_basis");
    const publicCards = [
      ...(await publicList({ size: 24 })).items,
      ...(await publicList({ size: 24, page: 2 })).items,
    ];
    for (const card of result.items)
      expect(card).toEqual(publicCards.find((row) => row.id === card.id));
    expect((await data()).rows).toEqual(originalData);
  });
  it("retains the new RPC in the rollback-only permission script with actor scoping", () => {
    const script = readFileSync(
      resolve(process.cwd(), "scripts/verify-admin-rpc-permissions.sql"),
      "utf8",
    );
    expect(script).toContain("-- SQL165:");
    expect(script).toContain("public.list_my_catalog_counselors(jsonb)");
    expect(script.trim().endsWith("ROLLBACK;")).toBe(true);
  });
  it("executes the SQL165 permission block without changing historical rows", async () => {
    const script = readFileSync(
      resolve(process.cwd(), "scripts/verify-admin-rpc-permissions.sql"),
      "utf8",
    );
    // This fixture installs the catalog RPCs. Run their complete permission block here.
    const block = script.match(/^-- SQL165:[\s\S]*?(?=^-- SQL\d+\b|^ROLLBACK;)/m)?.[0] ?? "";
    expect(block).toMatch(/END \$\$;\s*$/);
    await db.exec("BEGIN");
    try {
      await expect(db.exec(block)).resolves.toBeDefined();
    } finally {
      await db.exec("ROLLBACK");
    }
    expect((await data()).rows).toEqual(originalData);
  });
});
