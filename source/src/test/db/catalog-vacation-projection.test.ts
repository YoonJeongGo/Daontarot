// Disposable PGlite subset, synthetic Auth and controlled time/row fixtures.
// These are not actual Supabase/Auth, natural time passage or cron executions.
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, functionSql, IDS, migrationSql } from "./booking-db";
import type { CounselorAlert } from "@/lib/counselor-subscriptions";

const migration = "20261106010000_catalog_vacation_projection.sql";
const originalCardFile = "20261030040000_reference_counselor_coupons.sql";
const originalHomeFile = "20261026030000_reviews_presence_rankings.sql";
type Vacation = {
  state: "none" | "scheduled" | "active";
  startsAt: string | null;
  endsAt: string | null;
  asOf: string;
  nextBoundary: string | null;
};
type Card = { id: string; vacation: Vacation; [key: string]: unknown };
type Page = { actorId?: string; items: Card[]; total: number; page: number; size: number };
type HomeCard = { tarotistId: string; vacation: Vacation; [key: string]: unknown };
type HomeFeed = {
  hot: { items: HomeCard[]; generatedAt: string; stale: boolean; error: string | null };
  top: { items: HomeCard[]; generatedAt: string; stale: boolean; error: string | null };
  presence: HomeCard[];
  policy: Record<string, unknown>;
};
let db: PGlite;
let beforeFunctions: unknown, afterFunctions: unknown, beforeData: unknown, afterData: unknown;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const json = (v: unknown) => `${q(JSON.stringify(v))}::jsonb`;
const asIso = (v: string | null) => (v === null ? null : new Date(v).toISOString());
const normalized = (v: Vacation) => ({
  ...v,
  startsAt: asIso(v.startsAt),
  endsAt: asIso(v.endsAt),
  asOf: asIso(v.asOf),
  nextBoundary: asIso(v.nextBoundary),
});
async function rpc<T>(name: string, args = "", actor: string | null = null): Promise<T> {
  return ((await asUser(db, actor, `SELECT public.${name}(${args}) value`)).rows[0] as { value: T })
    .value;
}
async function at(value: string, counselor = IDS.tarotistId): Promise<Vacation> {
  const r = await db.query<{ value: Vacation }>(
    "SELECT private.catalog_vacation_json($1::uuid,$2::timestamptz) value",
    [counselor, value],
  );
  return normalized(r.rows[0].value) as Vacation;
}
async function fixture(
  start: string,
  end: string,
  options: { published?: boolean; counselor?: string; kind?: string; dispatched?: boolean } = {},
) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO private.counselor_alert_events(id,counselor_id,kind,title,starts_at,ends_at,published,created_by,dispatched_at)
     VALUES($1,$2,$3,'PRIVATE_FIXTURE_TITLE',$4,$5,$6,$7,CASE WHEN $8 THEN now() ELSE NULL END)`,
    [
      id,
      options.counselor ?? IDS.tarotistId,
      options.kind ?? "return",
      start,
      end,
      options.published ?? true,
      IDS.tarotist,
      options.dispatched ?? false,
    ],
  );
  return id;
}
const save = (start: string, end: string, event?: CounselorAlert) =>
  rpc<CounselorAlert>(
    "counselor_alert_save",
    `${event ? q(event.id) : "NULL"},'${IDS.tarotistId}','return','PRIVATE_MANAGER_TITLE',${q(start)},${q(end)},true,${event?.revision ?? 0},'${randomUUID()}'`,
    IDS.tarotist,
  );
const publish = (event: CounselorAlert, yes = true) =>
  rpc<CounselorAlert>(
    "counselor_alert_publish",
    `${q(event.id)},${yes},${event.revision},'${randomUUID()}'`,
    IDS.tarotist,
  );
async function homeCache() {
  const payload = [{ tarotistId: IDS.tarotistId, name: "synthetic snapshot", rank: 1 }];
  await db.query(
    "UPDATE private.community_rank_cache SET payload=$1::jsonb,generated_at=now(),dirty=false,error_code=NULL WHERE kind IN('hot','top')",
    [JSON.stringify(payload)],
  );
  await rpc(
    "heartbeat_tarotist_presence",
    `'${randomUUID()}','${IDS.tarotistId}','online'`,
    IDS.tarotist,
  );
  return payload;
}
const metadata = () =>
  db.query(
    "SELECT p.oid::regprocedure::text name,p.proowner,p.prosecdef,p.provolatile,p.proconfig,p.proacl::text,p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY name",
  );
const data = () =>
  db.query(
    "SELECT 'bookings' name,md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) hash FROM public.bookings t UNION ALL SELECT 'profiles',md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY user_id)::text,'')) FROM public.profiles t UNION ALL SELECT 'roles',md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY user_id,role)::text,'')) FROM public.user_roles t UNION ALL SELECT 'events',md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM private.counselor_alert_events t UNION ALL SELECT 'rank_cache',md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY kind)::text,'')) FROM private.community_rank_cache t UNION ALL SELECT 'community_policy',md5(coalesce(jsonb_agg(to_jsonb(t))::text,'')) FROM private.community_policy t ORDER BY name",
  );

beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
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
  const notification = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    notification.slice(
      notification.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      notification.indexOf("-- Closed vocabulary"),
    ),
  );
  await db.exec(migrationSql("20261029070000_reference_counselor_subscriptions.sql"));
  // Unrelated flash projection is the same explicit empty substitute as the
  // coupon tests. Vacation/subscription/booking functions below are actual SQL.
  await db.exec(
    "CREATE FUNCTION private.trial_flash_public_rows(uuid) RETURNS TABLE(card jsonb,phase text,ends_at timestamptz,id uuid) LANGUAGE sql AS $$SELECT NULL::jsonb,NULL::text,NULL::timestamptz,NULL::uuid WHERE false$$",
  );
  await db.exec(migrationSql(originalCardFile));
  await db.exec("CREATE SCHEMA extensions;CREATE EXTENSION pgcrypto WITH SCHEMA extensions");
  for (const file of [
    "20261102010000_catalog_discovery_filters.sql",
    "20261103010000_catalog_blog_link_moderation.sql",
    "20261103020000_catalog_consulted_filter.sql",
  ])
    await db.exec(migrationSql(file));
  await db.query(
    "INSERT INTO private.catalog_profiles(counselor_id,region,concern_tags,updated_by) VALUES($1,'서울',ARRAY['진로'],$3),($2,'부산',ARRAY['진로'],$3)",
    [IDS.tarotistId, IDS.otherTarotistId, IDS.admin],
  );
  beforeFunctions = (await metadata()).rows;
  beforeData = (await data()).rows;
  await db.exec(migrationSql(migration));
  afterFunctions = (await metadata()).rows;
  afterData = (await data()).rows;
}, 60000);
beforeEach(async () => {
  // Only this disposable in-memory fixture is reset. No official local service.
  await db.exec(
    "TRUNCATE private.counselor_alert_events,private.counselor_subscriptions,private.counselor_alert_requests,private.counselor_alert_runs,private.tarotist_presence_sessions,public.bookings,public.notifications CASCADE;UPDATE public.tarotists SET is_active=true",
  );
});
afterAll(async () => {
  await db?.close();
});

describe("public catalog vacation projection — isolated SQL and injected-time evidence", () => {
  it("preserves all existing functions except card/home vacation fields, owners/ACLs/search paths, cache policy and business rows", () => {
    const before = beforeFunctions as { name: string; prosrc: string }[];
    const after = (afterFunctions as { name: string; prosrc: string }[]).filter(
      (r) => r.name !== "private.catalog_vacation_json(uuid,timestamp with time zone)",
    );
    const added = "  'vacation',private.catalog_vacation_json(t.id,statement_timestamp()),\n";
    const stripHomeFields = (value: string) =>
      value.replaceAll(
        /,'vacation',private\.catalog_vacation_json\([tq]\.id,statement_timestamp\(\)\)/g,
        "",
      );
    expect(functionSql(migration, "private.catalog_card").replace(added, "")).toBe(
      functionSql(originalCardFile, "private.catalog_card"),
    );
    expect(
      stripHomeFields(functionSql(migration, "public.get_tarotist_discovery")).replace(
        "CREATE OR REPLACE FUNCTION",
        "CREATE FUNCTION",
      ),
    ).toBe(functionSql(originalHomeFile, "public.get_tarotist_discovery"));
    expect(
      after.map((r) => {
        if (r.name === "private.catalog_card(uuid)")
          return { ...r, prosrc: r.prosrc.replace(added, "") };
        if (r.name === "get_tarotist_discovery()")
          return { ...r, prosrc: stripHomeFields(r.prosrc) };
        return r;
      }),
    ).toEqual(before);
    expect(afterData).toEqual(beforeData);
  });
  it.each([
    ["2099-01-06T00:59:59.999Z", "scheduled", "2099-01-06T01:00:00.000Z"],
    ["2099-01-06T01:00:00.000Z", "active", "2099-01-06T02:00:00.000Z"],
    ["2099-01-06T01:59:59.999Z", "active", "2099-01-06T02:00:00.000Z"],
    ["2099-01-06T02:00:00.000Z", "none", null],
  ])("uses half-open boundaries at %s", async (time, state, nextBoundary) => {
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    expect(await at(time!)).toEqual({
      state,
      startsAt: state === "none" ? null : "2099-01-06T01:00:00.000Z",
      endsAt: state === "none" ? null : "2099-01-06T02:00:00.000Z",
      asOf: time,
      nextBoundary,
    });
  });
  it("never publishes draft dates, rejects editing a published row, and hides withdrawal immediately", async () => {
    const draft = await save("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    expect((await at("2099-01-06T01:30:00Z")).state).toBe("none");
    const shown = await publish(draft);
    const publicBefore = await at("2099-01-06T01:30:00Z");
    await expect(save("2099-01-06T03:00:00Z", "2099-01-06T04:00:00Z", shown)).rejects.toThrow(
      "ALERT_IMMUTABLE",
    );
    const independentDraft = await save("2099-01-07T01:00:00Z", "2099-01-07T02:00:00Z");
    await save("2099-01-08T01:00:00Z", "2099-01-08T02:00:00Z", independentDraft);
    expect(await at("2099-01-06T01:30:00Z")).toEqual(publicBefore);
    await publish(shown, false);
    expect((await at("2099-01-06T01:30:00Z")).state).toBe("none");
  });
  it("keeps the existing overlap rejection and merges allowed adjacent published intervals without an early return", async () => {
    await publish(await save("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z"));
    const overlap = await save("2099-01-06T01:30:00Z", "2099-01-06T02:30:00Z");
    await expect(publish(overlap)).rejects.toThrow("ALERT_VACATION_OVERLAP");
    await publish(await save("2099-01-06T02:00:00Z", "2099-01-06T03:00:00Z"));
    expect(await at("2099-01-06T02:00:00Z")).toEqual({
      state: "active",
      startsAt: "2099-01-06T01:00:00.000Z",
      endsAt: "2099-01-06T03:00:00.000Z",
      asOf: "2099-01-06T02:00:00.000Z",
      nextBoundary: "2099-01-06T03:00:00.000Z",
    });
  });
  it("uses a running maximum for nested historical overlaps and keeps genuinely separated windows separate", async () => {
    // Deliberate historical overlap fixtures do not weaken the publication RPC.
    for (const [start, end] of [
      ["01:00", "05:00"],
      ["02:00", "03:00"],
      ["04:00", "06:00"],
      ["06:00", "07:00"],
      ["09:00", "10:00"],
    ])
      await fixture(`2099-01-06T${start}:00Z`, `2099-01-06T${end}:00Z`);
    const active = await at("2099-01-06T06:30:00Z");
    expect(active).toMatchObject({
      state: "active",
      startsAt: "2099-01-06T01:00:00.000Z",
      endsAt: "2099-01-06T07:00:00.000Z",
      nextBoundary: "2099-01-06T07:00:00.000Z",
    });
    expect(await at("2099-01-06T08:00:00Z")).toMatchObject({
      state: "scheduled",
      startsAt: "2099-01-06T09:00:00.000Z",
      endsAt: "2099-01-06T10:00:00.000Z",
      nextBoundary: "2099-01-06T09:00:00.000Z",
    });
    expect(await at("2099-01-06T10:00:00Z")).toMatchObject({
      state: "none",
      startsAt: null,
      endsAt: null,
      nextBoundary: null,
    });
  });
  it("ignores flash events, unpublished rows and inactive counselor schedules without exposing private metadata", async () => {
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z", { kind: "flash_trial" });
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z", { published: false });
    expect((await at("2099-01-06T01:30:00Z")).state).toBe("none");
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    const shown = await at("2099-01-06T01:30:00Z");
    expect(Object.keys(shown).sort()).toEqual(
      ["state", "startsAt", "endsAt", "asOf", "nextBoundary"].sort(),
    );
    expect(JSON.stringify(shown)).not.toMatch(
      /PRIVATE_|revision|title|createdBy|dispatched|subscriber|reason/,
    );
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    expect((await at("2099-01-06T01:30:00Z")).state).toBe("none");
    expect(
      (await rpc<Page>("list_catalog_counselors", "'{}'::jsonb")).items.some(
        (x) => x.id === IDS.tarotistId,
      ),
    ).toBe(false);
    await expect(rpc("get_catalog_counselor", q(IDS.tarotistId))).rejects.toThrow(
      "Counselor unavailable",
    );
  });
  it("uses one server statement time across cards, detail and discovery without requiring a subscription or Auth", async () => {
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    const read = (actor: string | null) =>
      asUser(
        db,
        actor,
        `SELECT public.list_catalog_counselors('{}') catalog,public.get_catalog_counselor('${IDS.tarotistId}') detail,public.list_catalog_discovery('{"mode":"concerns","concerns":["진로"]}') discovery`,
      );
    for (const actor of [null, IDS.customerA, IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops]) {
      const row = (await read(actor)).rows[0] as { catalog: Page; detail: Card; discovery: Page };
      expect(row.catalog.items.find((x) => x.id === IDS.tarotistId)?.vacation).toEqual(
        row.detail.vacation,
      );
      expect(row.discovery.items.find((x) => x.id === IDS.tarotistId)?.vacation).toEqual(
        row.detail.vacation,
      );
      expect(
        new Set(
          [...row.catalog.items, ...row.discovery.items, row.detail].map((x) => x.vacation.asOf),
        ).size,
      ).toBe(1);
      expect(row.detail.vacation.state).toBe("scheduled");
    }
    expect(
      (await db.query("SELECT count(*)::int n FROM private.counselor_subscriptions")).rows[0],
    ).toEqual({ n: 0 });
    expect(
      (await db.query("SELECT count(*)::int n FROM private.counselor_alert_deliveries")).rows[0],
    ).toEqual({ n: 0 });
  });
  it("projects current public vacation into all home arrays with the same statement time as detail without changing cached ranks", async () => {
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    await homeCache();
    const cacheBefore = (await db.query("SELECT * FROM private.community_rank_cache ORDER BY kind"))
      .rows;
    const policyBefore = (await db.query("SELECT * FROM private.community_policy")).rows;
    for (const actor of [null, IDS.customerA, IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops]) {
      const row = (
        await asUser(
          db,
          actor,
          `SELECT public.get_tarotist_discovery() home,public.get_catalog_counselor('${IDS.tarotistId}') detail`,
        )
      ).rows[0] as { home: HomeFeed; detail: Card };
      expect(row.home.hot.items).toHaveLength(1);
      expect(row.home.top.items).toHaveLength(1);
      expect(row.home.presence).toHaveLength(1);
      for (const card of [...row.home.hot.items, ...row.home.top.items, ...row.home.presence]) {
        expect(card.vacation).toEqual(row.detail.vacation);
        expect(card.vacation.state).toBe("scheduled");
        expect(Object.keys(card.vacation).sort()).toEqual([
          "asOf",
          "endsAt",
          "nextBoundary",
          "startsAt",
          "state",
        ]);
      }
      expect(row.home.hot).toMatchObject({ stale: false, error: null });
      expect(row.home.top).toMatchObject({ stale: false, error: null });
    }
    expect(
      (await db.query("SELECT * FROM private.community_rank_cache ORDER BY kind")).rows,
    ).toEqual(cacheBefore);
    expect((await db.query("SELECT * FROM private.community_policy")).rows).toEqual(policyBefore);
  });
  it("recomputes vacation on stale home snapshots after withdrawal while preserving ranking payload, generation time and refresh-failure behavior", async () => {
    const event = await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    await homeCache();
    const initial = await rpc<HomeFeed>("get_tarotist_discovery");
    const before = (
      await db.query(
        "SELECT kind,payload,generated_at FROM private.community_rank_cache ORDER BY kind",
      )
    ).rows;
    // Only the unrelated ranking builder fails in this disposable DB. The
    // actual home read/projection functions and existing fallback are exercised.
    await db.exec(
      "CREATE OR REPLACE FUNCTION private.build_community_rankings(_kind text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic refresh failure'; END $$;UPDATE private.community_rank_cache SET dirty=true WHERE kind IN('hot','top')",
    );
    try {
      const stale = await rpc<HomeFeed>("get_tarotist_discovery");
      expect(stale.hot.items[0].vacation.state).toBe("scheduled");
      await db.query("UPDATE private.counselor_alert_events SET published=false WHERE id=$1", [
        event,
      ]);
      const withdrawn = await rpc<HomeFeed>("get_tarotist_discovery");
      for (const kind of ["hot", "top"] as const) {
        expect(withdrawn[kind]).toMatchObject({
          generatedAt: initial[kind].generatedAt,
          stale: true,
          error: "ranking_refresh_failed",
        });
        expect(withdrawn[kind].items[0]).toMatchObject({
          tarotistId: IDS.tarotistId,
          rank: 1,
          name: "synthetic snapshot",
          vacation: { state: "none", startsAt: null, endsAt: null, nextBoundary: null },
        });
      }
      expect(withdrawn.presence[0].vacation.state).toBe("none");
      expect(
        (
          await db.query(
            "SELECT kind,payload,generated_at FROM private.community_rank_cache ORDER BY kind",
          )
        ).rows,
      ).toEqual(before);
      await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
      const inactive = await rpc<HomeFeed>("get_tarotist_discovery");
      expect(inactive.hot.items).toEqual([]);
      expect(inactive.top.items).toEqual([]);
      expect(inactive.presence).toEqual([]);
    } finally {
      await db.exec(
        functionSql(originalHomeFile, "private.build_community_rankings").replace(
          "CREATE FUNCTION",
          "CREATE OR REPLACE FUNCTION",
        ),
      );
    }
  });
  it("preserves exact booking overlap boundaries, Korean partial-day times, and private scheduler execution rights", async () => {
    await publish(await save("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z"));
    for (const [time, expected] of [
      ["09:30", true],
      ["10:00", false],
      ["10:30", false],
      ["11:00", true],
    ] as const) {
      const r = await db.query<{ open: boolean }>(
        "SELECT private.booking_window_is_open($1,'2099-01-06',$2::time,30) open",
        [IDS.tarotistId, time],
      );
      expect(r.rows[0].open).toBe(expected);
    }
    const r = await at("2099-01-06T10:30:00+09:00");
    expect(r).toMatchObject({
      state: "active",
      startsAt: "2099-01-06T01:00:00.000Z",
      endsAt: "2099-01-06T02:00:00.000Z",
    });
    for (const role of ["anon", "authenticated", "service_role"]) {
      const allowed = await db.query<{ projection: boolean; dispatch: boolean }>(
        "SELECT has_function_privilege($1,'private.catalog_vacation_json(uuid,timestamptz)','EXECUTE') projection,has_function_privilege($1,'private.dispatch_counselor_alerts()','EXECUTE') dispatch",
        [role],
      );
      expect(allowed.rows[0]).toEqual({ projection: false, dispatch: false });
    }
    for (const actor of [null, IDS.customerA, IDS.admin]) {
      await expect(
        asUser(db, actor, "SELECT * FROM private.counselor_alert_events"),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asUser(db, actor, `SELECT private.catalog_vacation_json('${IDS.tarotistId}',now())`),
      ).rejects.toThrow(/permission denied/);
    }
  });
  it("reproduces the pre-repair SQL167 adjacent-event notification while an ended window disappears on time", async () => {
    const now = (await db.query<{ time: string }>("SELECT now()::text time")).rows[0].time;
    const base = Date.parse(now);
    const start = new Date(base - 7200000).toISOString(),
      boundary = new Date(base - 3600000).toISOString(),
      end = new Date(base + 3600000).toISOString();
    const first = await fixture(start, boundary);
    await fixture(boundary, end);
    await db.query(
      "INSERT INTO private.counselor_subscriptions(owner_id,counselor_id,kind,active,active_since) VALUES($1,$2,'return',true,$3)",
      [IDS.customerA, IDS.tarotistId, start],
    );
    expect(await at(boundary)).toMatchObject({ state: "active", startsAt: start, endsAt: end });
    const result = (
      await db.query<{ result: { processed: number; delivered: number } }>(
        "SELECT private.dispatch_counselor_alerts() result",
      )
    ).rows[0].result;
    expect(result).toMatchObject({ processed: 1, delivered: 1 });
    expect(
      (await db.query("SELECT event_id FROM private.counselor_alert_deliveries")).rows,
    ).toEqual([{ event_id: first }]);
    expect((await at(now)).state).toBe("active");
    expect((await at(end)).state).toBe("none");
    // This fixture stops at SQL167. return-dispatch.test.ts exercises the subsequent repair.
  });
  it("keeps personal completed-history selection caller-bound while adding the same public projection", async () => {
    // Historical booking bootstrap in this disposable DB only, not a real sale.
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    try {
      await db.query(
        "INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment) VALUES($1,$2,$3,current_date-2,'10:00',30,30000,1,'completed','paid','live')",
        [randomUUID(), IDS.customerA, IDS.tarotistId],
      );
    } finally {
      await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    }
    await fixture("2099-01-06T01:00:00Z", "2099-01-06T02:00:00Z");
    const own = await rpc<Page>(
      "list_my_catalog_counselors",
      json({ region: "서울", concern: "진로", page: 1, size: 6 }),
      IDS.customerA,
    );
    expect(own).toMatchObject({ actorId: IDS.customerA, total: 1, page: 1, size: 6 });
    expect(own.items[0]).toMatchObject({ id: IDS.tarotistId, vacation: { state: "scheduled" } });
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops])
      expect((await rpc<Page>("list_my_catalog_counselors", "'{}'", actor)).total).toBe(0);
    await expect(rpc("list_my_catalog_counselors", "'{}'")).rejects.toThrow(/permission denied/);
    const all = await rpc<Page>(
      "list_catalog_counselors",
      json({ region: "서울", sort: "price_asc", size: 1 }),
    );
    expect(all).toMatchObject({ total: 1, page: 1, size: 1 });
    expect(all.items[0].id).toBe(IDS.tarotistId);
  });
});
