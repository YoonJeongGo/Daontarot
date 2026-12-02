// Disposable PGlite subset: real indicated SQL, synthetic Auth/data and flash stub.
// This is not actual Supabase Auth, native deployment, location or payment proof.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { CounselorPage } from "@/lib/catalog.types";
import type { DiscoveryPage } from "@/lib/catalog-discovery";

let db: PGlite;
const literal = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const id = (index: number) => `20000000-0000-4000-9000-${String(index).padStart(12, "0")}`;
const origin = { latitude: 37.6, longitude: 127.0 };
const sorts = ["name", "newest", "price_asc", "reviews", "rating"];
async function rpc<T>(name: string, input: unknown, actor: string | null = null): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${literal(input)}) value`)).rows[0] as {
      value: T;
    }
  ).value;
}
const catalog = (input: unknown = {}, actor: string | null = null) =>
  rpc<CounselorPage>("list_catalog_counselors", input, actor);
const discovery = (input: unknown = {}, actor: string | null = null) =>
  rpc<DiscoveryPage>("list_catalog_discovery", input, actor);
const conditions: Record<string, unknown>[] = [
  {},
  { query: " 합성 " },
  { query: "존재하지않는이름" },
  { region: "서울" },
  { region: "서" },
  { concern: "진로" },
  { concern: "진" },
  { concern: "관계" },
  { field: "tarot", method: "booking" },
  { online: true },
  { today: true },
  { coupons: true },
  { online: false, today: false, coupons: false },
  { query: "합성", region: "서울", concern: "진로", field: "tarot", method: "booking" },
  { query: "합성", region: "서울", concern: "진로", online: true, coupons: true },
];
const baselineQueries = [
  ...conditions,
  ...sorts.flatMap((sort) => [
    { sort, size: 6 },
    { sort, page: 2, size: 6 },
    { sort, page: 3, size: 6 },
  ]),
  { page: 1000, size: 24 },
];
let originalFunctionDefinitions: string[];
let originalPrivateFunctions: unknown;
let oldMetadata: unknown;
const metadata = async () =>
  (
    await db.query(
      "SELECT oid::regprocedure::text name,proowner,proacl::text,prosecdef,provolatile,proconfig FROM pg_proc WHERE oid IN ('public.list_catalog_counselors(jsonb)'::regprocedure,'public.list_catalog_discovery(jsonb)'::regprocedure) ORDER BY name",
    )
  ).rows;

const privateDefinitions = async () =>
  (
    await db.query(
      "SELECT p.oid::regprocedure::text name,pg_get_functiondef(p.oid) definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.prokind='f' AND p.proname NOT IN ('catalog_filter_options','catalog_filter_matches') ORDER BY name",
    )
  ).rows;

// Compare each query against the real pre-161 functions on the same fixture.
// Gathering all 35 old RPC results in beforeAll made unrelated assertions skip
// when their cumulative work exceeded the hook budget. Each original/current
// pair now belongs to its existing test and keeps its unchanged timeout.
// Migration161 changes only these two existing public functions; the final
// security test also checks that every existing private definition is unchanged.
async function originalRpc<T>(
  name: "list_catalog_counselors" | "list_catalog_discovery",
  input: unknown,
): Promise<T> {
  await db.exec("BEGIN");
  try {
    await db.exec(originalFunctionDefinitions.map((definition) => `${definition};`).join("\n"));
    await db.exec("SET LOCAL ROLE anon; SELECT set_config('request.jwt.claim.sub','',true)");
    return (
      (await db.query(`SELECT public.${name}(${literal(input)}) value`)).rows[0] as { value: T }
    ).value;
  } finally {
    // Both function definitions and any RPC side effects are rolled back.
    await db.exec("ROLLBACK");
  }
}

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
    "20261029010000_reference_benefits_ledger.sql",
    "20261029040000_reference_benefit_gifts.sql",
  ])
    await db.exec(migrationSql(file));
  // Same explicitly unrelated flash projection substitute used by coupon subset tests.
  await db.exec(
    "CREATE FUNCTION private.trial_flash_public_rows(uuid) RETURNS TABLE(card jsonb,phase text,ends_at timestamptz,id uuid) LANGUAGE sql AS $$SELECT NULL::jsonb,NULL::text,NULL::timestamptz,NULL::uuid WHERE false$$",
  );
  await db.exec(migrationSql("20261030040000_reference_counselor_coupons.sql"));
  await db.exec("UPDATE public.tarotists SET is_active=false");
  for (let index = 1; index <= 16; index++) {
    await db.query(
      "INSERT INTO public.tarotists(id,user_id,slug,name,title,specialty,price_30min,is_active,created_at) VALUES($1,$2,$3,$4,'합성 소개','합성 상담', $5,$6,now()-$7::integer*interval '1 day')",
      [
        id(index),
        IDS.tarotist,
        `discovery-${index}`,
        `합성 ${String(Math.ceil(index / 2)).padStart(2, "0")}`,
        (20 - index) * 1000,
        index !== 16,
        Math.ceil(index / 2),
      ],
    );
    await db.query(
      "INSERT INTO private.catalog_profiles(counselor_id,region,concern_tags,updated_by) VALUES($1,$2,$3,$4)",
      [
        id(index),
        index <= 12 ? "서울" : "부산",
        index === 2 ? ["진로", "관계"] : ["진로"],
        IDS.admin,
      ],
    );
    if (index !== 15)
      await db.query(
        "INSERT INTO private.catalog_extensions(counselor_id,area,updated_by) VALUES($1,$2,$3)",
        [id(index), index <= 12 ? "seoul" : "busan", IDS.admin],
      );
  }
  await db.query(
    "INSERT INTO private.tarotist_presence_sessions(session_id,user_id,tarotist_id,state,heartbeat_at) VALUES(gen_random_uuid(),$1,$2,'online',now()+interval '1 hour')",
    [IDS.tarotist, id(7)],
  );
  await db.exec("UPDATE private.benefit_settings SET allow_test=true");
  const created = (
    (
      await asUser(
        db,
        IDS.admin,
        `SELECT public.counselor_coupon_create('${id(7)}','{"title":"합성 쿠폰","attendancePoints":1,"couponCost":10,"totalStock":3,"perUserLimit":2,"validDays":7}',100,now()-interval '1 hour',now()+interval '1 day','합성 정책',gen_random_uuid()) value`,
      )
    ).rows[0] as { value: { policyId: string } }
  ).value;
  await asUser(
    db,
    IDS.admin,
    `SELECT public.counselor_coupon_publish('${created.policyId}',true,1,'합성 게시',gen_random_uuid())`,
  );
  // Historical aggregate fixtures exist only in this disposable DB. No actual transaction.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  try {
    const customers = [IDS.customerA, IDS.customerB, IDS.admin, IDS.ops, IDS.unrelatedTarotist];
    for (const index of [1, 2, 3]) {
      for (let offset = 0; offset < 5 + index; offset++) {
        const booking = `30000000-0000-4000-9000-${String(index * 100 + offset).padStart(12, "0")}`;
        await db.query(
          "INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at) VALUES($1,$2,$3,current_date-$4::integer,'10:00',30,30000,1,'completed','paid','live',now()-interval '1 day')",
          [booking, customers[offset % 5], id(index), offset + 10],
        );
        if (offset < index)
          await db.query(
            "INSERT INTO private.consultation_reviews(booking_id,customer_id,tarotist_id,rating,body) VALUES($1,$2,$3,$4,'합성 후기')",
            [booking, customers[offset % 5], id(index), index === 2 ? 5 : 4],
          );
      }
    }
  } finally {
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  }
  originalFunctionDefinitions = (
    await db.query<{ definition: string }>(
      "SELECT pg_get_functiondef(oid) definition FROM pg_proc WHERE oid IN ('public.list_catalog_counselors(jsonb)'::regprocedure,'public.list_catalog_discovery(jsonb)'::regprocedure) ORDER BY oid::regprocedure::text",
    )
  ).rows.map((row) => row.definition);
  originalPrivateFunctions = await privateDefinitions();
  oldMetadata = await metadata();
  await db.exec(migrationSql("20261102010000_catalog_discovery_filters.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("catalog/discovery shared predicates — isolated subset, not native Auth proof", () => {
  it.each(baselineQueries.map((query, index) => ({ query, index })))(
    "preserves catalog defaults, conditions, facets and pagination case $index",
    async ({ query }) => {
      const expected = await originalRpc<CounselorPage>("list_catalog_counselors", query);
      expect(await catalog(query)).toEqual(expected);
    },
  );
  it("keeps published coupon and online positive matches", async () => {
    expect((await originalRpc<CounselorPage>("list_catalog_counselors", {})).total).toBe(15);
    expect((await catalog({ coupons: true })).items.map((row) => row.id)).toEqual([id(7)]);
    expect((await catalog({ online: true })).items.map((row) => row.id)).toEqual([id(7)]);
  });

  it.each(
    [{}, { concerns: ["진로"] }, { mode: "nearby", origin }, { mode: "regular" }].map(
      (input, index) => ({ input, index }),
    ),
  )("keeps omitted and empty catalog compatible in mode case $index", async ({ input }) => {
    const expected = await originalRpc<DiscoveryPage>("list_catalog_discovery", input);
    expect(await discovery(input)).toEqual(expected);
    expect(await discovery({ ...input, catalog: {} })).toEqual(expected);
  });
  it.each(conditions.map((query, index) => ({ query, index })))(
    "filters the entire discovery candidate set before paging in case $index",
    async ({ query }) => {
      const ordinary = await catalog({ ...query, size: 24 });
      const pages = [
        await discovery({ mode: "nearby", origin, catalog: query }),
        await discovery({ mode: "nearby", origin, catalog: query, page: 2 }),
        await discovery({ mode: "nearby", origin, catalog: query, page: 3 }),
      ];
      const expected = ordinary.items.filter((row) => row.id !== id(15)).map((row) => row.id);
      expect(pages.every((page) => page.size === 6 && page.total === expected.length)).toBe(true);
      expect(pages.flatMap((page) => page.items.map((row) => row.id)).sort()).toEqual(
        expected.sort(),
      );
    },
  );

  it("keeps full six-card boundaries, exact total, stable ties and out-of-range empty pages", async () => {
    const first = await discovery({ mode: "nearby", origin });
    const second = await discovery({ mode: "nearby", origin, page: 2 });
    const third = await discovery({ mode: "nearby", origin, page: 3 });
    expect([first.items.length, second.items.length, third.items.length]).toEqual([6, 6, 2]);
    expect([first.total, second.total, third.total]).toEqual([14, 14, 14]);
    expect(
      new Set([...first.items, ...second.items, ...third.items].map((row) => row.id)).size,
    ).toBe(14);
    expect(await discovery({ mode: "nearby", origin, page: 2 })).toEqual(second);
    expect(await discovery({ mode: "nearby", origin, page: 1000 })).toMatchObject({
      items: [],
      total: 14,
      size: 6,
      page: 1000,
    });
  });
  it("keeps distance, match count and repeat ratio primary over selected catalog sorting", async () => {
    expect(
      (await discovery({ mode: "nearby", origin, catalog: { sort: "price_asc" } })).items.map(
        (row) => row.id,
      ),
    ).toEqual([12, 11, 10, 9, 8, 7].map(id));
    expect(
      (
        await discovery({
          mode: "concerns",
          concerns: ["진로", "관계"],
          catalog: { sort: "price_asc" },
        })
      ).items[0].id,
    ).toBe(id(2));
    expect(
      (await discovery({ mode: "regular", catalog: { sort: "newest" } })).items.map(
        (row) => row.id,
      ),
    ).toEqual([3, 2, 1].map(id));
  });
  it.each(sorts)("uses catalog %s ordering across pages when mode priority ties", async (sort) => {
    const expected = (await catalog({ region: "서울", sort, size: 24 })).items.map((row) => row.id);
    const actual = [
      await discovery({ mode: "nearby", origin, catalog: { region: "서울", sort } }),
      await discovery({ mode: "nearby", origin, catalog: { region: "서울", sort }, page: 2 }),
    ];
    expect(actual.flatMap((page) => page.items.map((row) => row.id))).toEqual(expected);
  });

  it("uses the same public projection for anonymous and authenticated callers without hidden identities", async () => {
    const input = { mode: "nearby", origin, catalog: { online: true, coupons: true } };
    const anonymous = await discovery(input);
    for (const actor of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.admin])
      expect(await discovery(input, actor)).toEqual(anonymous);
    expect(anonymous).toMatchObject({ total: 1, size: 6 });
    expect(JSON.stringify(anonymous)).not.toMatch(/updatedBy|userId|actorId|draftFaqs/);
    expect(anonymous.items[0].coupon).toBeTruthy();
    expect((await discovery({ mode: "regular", catalog: { region: "부산" } })).total).toBe(0);
  });

  it("rejects unsupported nested keys, types and boundaries without silently ignoring filters", async () => {
    for (const invalid of [
      null,
      [],
      "all",
      { page: 1 },
      { size: 6 },
      { userId: IDS.admin },
      { query: 2 },
      { region: [] },
      { concern: null },
      { online: "true" },
      { today: 1 },
      { coupons: null },
      { sort: "best" },
      { field: "astrology" },
      { method: "visit" },
      { query: "가".repeat(81) },
      { region: "가".repeat(41) },
      { concern: "가".repeat(31) },
    ]) {
      await expect(discovery({ mode: "nearby", origin, catalog: invalid })).rejects.toThrow(
        /catalog query/,
      );
      if (
        invalid &&
        typeof invalid === "object" &&
        !Array.isArray(invalid) &&
        !("page" in invalid) &&
        !("size" in invalid)
      )
        await expect(catalog(invalid)).rejects.toThrow(/catalog query/);
    }
    for (const invalid of [
      { mode: "nearby" },
      { mode: "nearby", origin: { latitude: 37.61, longitude: 127 } },
      { page: "1" },
      { page: 0 },
      { page: 1001 },
      { concerns: ["진로", "진로"] },
      { concerns: ["없는주제"] },
    ])
      await expect(discovery(invalid)).rejects.toThrow();
    for (const invalid of [
      { page: "1" },
      { page: null },
      { size: "6" },
      { page: 0 },
      { size: 25 },
      { page: 1.5 },
    ])
      await expect(catalog(invalid)).rejects.toThrow();
    expect(
      await discovery({ mode: "nearby", origin, catalog: { query: "없는이름" } }),
    ).toMatchObject({ total: 0, items: [] });
  });

  it("preserves existing function ownership/ACL/settings and denies direct helper execution to all clients", async () => {
    expect(originalFunctionDefinitions).toHaveLength(2);
    expect(await privateDefinitions()).toEqual(originalPrivateFunctions);
    expect(await metadata()).toEqual(oldMetadata);
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const fn of [
        "private.catalog_filter_options(jsonb)",
        "private.catalog_filter_matches(jsonb,jsonb)",
      ])
        expect(
          (
            await db.query<{ allowed: boolean }>(
              "SELECT has_function_privilege($1,$2,'EXECUTE') allowed",
              [role, fn],
            )
          ).rows[0].allowed,
        ).toBe(false);
    }
    for (const actor of [null, IDS.customerA, IDS.admin])
      await expect(
        asUser(db, actor, "SELECT private.catalog_filter_options('{}')"),
      ).rejects.toThrow(/permission denied/);
    expect(
      (await db.query<{ n: number }>("SELECT count(*)::integer n FROM private.catalog_preferences"))
        .rows[0].n,
    ).toBe(0);
  });
});
