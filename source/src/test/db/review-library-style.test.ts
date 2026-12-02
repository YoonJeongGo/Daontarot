import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { ReviewLibraryPage } from "@/lib/review-library.types";
import { REVIEW_STYLES } from "@/lib/review-extensions.types";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
let sequence = 0;
const migration = "20261115010000_review_library_style_filter.sql";
const signature = "public.list_review_library_v2(uuid,text,text,integer,integer,text)";
type Seed = { id: string; booking: string };
type StylePage = ReviewLibraryPage & {
  styleCounts: { all: number; styles: Record<(typeof REVIEW_STYLES)[number], number> };
};
type Selection = {
  counselor?: string | null;
  mode?: "all" | "helpful" | "followup";
  concern?: string;
  style?: string;
  page?: number;
  size?: number;
};
async function call<T>(actor: string | null, expression: string) {
  return (await asUser(db, actor, `SELECT ${expression} value`)).rows[0] as { value: T };
}
async function list(input: Selection = {}, actor: string | null = null) {
  const { counselor = null, mode = "all", concern = "", style = "", page = 1, size = 10 } = input;
  // These arguments come only from the synthetic fixtures in this test file.
  return (
    await call<StylePage>(
      actor,
      `public.list_review_library_v2(${counselor ? `'${counselor}'` : "NULL"},'${mode}','${concern}',${page},${size},'${style}')`,
    )
  ).value;
}
async function seed({
  styles,
  concern = "연애",
  counselor = IDS.tarotistId,
  rating = 1,
}: {
  styles?: string[];
  concern?: string;
  counselor?: string;
  rating?: number;
} = {}): Promise<Seed> {
  const n = ++sequence;
  const booking = `30000000-0000-4000-9000-${String(910000 + n).padStart(12, "0")}`;
  // In-memory historical fixtures only. These synthetic live-classified rows
  // are neither actual bookings/payments nor official Supabase Auth evidence.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  await db.query(
    `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at)
     VALUES($1,$2,$3,'2020-01-01'::date-$4::integer,'10:00',30,30000,1,'completed','paid','live','2020-01-01T01:00:00Z')`,
    [booking, IDS.customerA, counselor, n],
  );
  await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  const { id } = (
    await call<{ id: string }>(
      IDS.customerA,
      `public.save_booking_review('${booking}',${rating},'합성 평가 ${n}')`,
    )
  ).value;
  await db.query(
    "UPDATE private.consultation_reviews SET created_at='2020-01-03T01:00:00Z'::timestamptz+$2::integer*interval '1 second' WHERE id=$1",
    [id, n],
  );
  if (styles) {
    await call(
      IDS.customerA,
      `public.save_review_metadata('${id}',ARRAY['${concern}'],ARRAY[${styles.map((s) => `'${s}'`).join(",")}]::text[],0)`,
    );
  }
  return { id, booking };
}
async function followup(review: Seed, created: string, updated = created) {
  const revision =
    (
      await db.query<{ revision: number }>(
        "SELECT revision FROM private.review_extensions WHERE review_id=$1",
        [review.id],
      )
    ).rows[0]?.revision ?? 0;
  await call(
    IDS.customerA,
    `public.save_review_followup('${review.id}','합성 후속 경험',${revision})`,
  );
  await db.query(
    "UPDATE private.review_extensions SET followup_created_at=$2::timestamptz,followup_updated_at=$3::timestamptz WHERE review_id=$1",
    [review.id, created, updated],
  );
}
async function helpful(review: Seed, actor = IDS.customerB) {
  await call(actor, `public.set_review_helpful('${review.id}',true)`);
}
beforeEach(async () => {
  db = await createBookingDb();
  sequence = 0;
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027070000_reference_review_extensions.sql",
    "20261027130000_reference_review_library.sql",
    "20261030050000_reference_review_elapsed.sql",
    migration,
    "20261130080000_featured_review_page.sql",
  ])
    await db.exec(migrationSql(file));
});
afterEach(async () => db?.close());

describe("public review library style RPC (isolated PGlite subset)", () => {
  it("locates the featured public review on its real page while retaining every filter and moderation rule", async () => {
    const first = await seed({ styles: ["차분한"] });
    for (let i = 0; i < 11; i++) await seed({ styles: ["차분한"] });
    await helpful(first);
    await call(
      IDS.tarotist,
      `public.reply_to_consultation_review('${first.id}','공개된 합성 답글')`,
    );
    const focused = async (id = IDS.tarotistId, style = "차분한", mode = "all") =>
      (
        await call<StylePage>(
          null,
          `public.list_featured_review_page('${id}','${mode}','연애',1,10,'${style}','${first.id}')`,
        )
      ).value;
    expect(await focused()).toEqual(
      await list({ counselor: IDS.tarotistId, concern: "연애", style: "차분한", page: 2 }),
    );
    expect((await focused()).items.at(-1)).toMatchObject({
      id: first.id,
      reply: "공개된 합성 답글",
    });
    expect(await focused(IDS.tarotistId, "차분한", "helpful")).toMatchObject({ page: 1, total: 1 });
    for (const result of [
      await focused(IDS.otherTarotistId),
      await focused(IDS.tarotistId, "공감하는"),
    ])
      expect(result).toMatchObject({ page: 1, total: 0, items: [] });
    await call(
      IDS.admin,
      `public.moderate_consultation_review('${first.id}',true,'합성 후기 숨김')`,
    );
    const hidden = await focused();
    expect(hidden).toMatchObject({ page: 1, total: 11 });
    expect(hidden.items.some((r) => r.id === first.id)).toBe(false);
    await call(IDS.customerA, `public.delete_booking_review('${first.booking}')`);
    expect(await focused()).toEqual(hidden);
  });
  it.each(REVIEW_STYLES)("matches only individual review tags for %s", async (style) => {
    const matching = await seed({ styles: [style] });
    await seed({ styles: [REVIEW_STYLES.find((s) => s !== style)!] });
    const result = await list({ style });
    expect(result.total).toBe(1);
    expect(result.items.map((r) => r.id)).toEqual([matching.id]);
    expect(result.items[0].styleTags).toContain(style);
    expect(result.styleCounts.all).toBe(2);
    expect(result.styleCounts.styles[style]).toBe(1);
    expect((await list({ style }, IDS.customerB)).items.map((r) => r.id)).toEqual([matching.id]);
  });

  it("counts a multi-tag review once, includes absent/empty metadata only in all styles, and preserves legacy results", async () => {
    const multiple = await seed({ styles: ["차분한", "공감하는", "구체적인"] });
    const absent = await seed();
    const empty = await seed({ styles: [] });
    const counts = { all: 3, styles: { 차분한: 1, 직설적인: 0, 공감하는: 1, 구체적인: 1 } };
    for (const style of ["차분한", "공감하는", "구체적인"]) {
      const result = await list({ style });
      expect(result.total).toBe(1);
      expect(result.items.map((r) => r.id)).toEqual([multiple.id]);
      expect(result.styleCounts).toEqual(counts);
    }
    const all = await list();
    expect(all.total).toBe(3);
    expect(all.items.map((r) => r.id)).toEqual([empty.id, absent.id, multiple.id]);
    expect((await list({ style: "직설적인" })).items).toEqual([]);
    expect((await list({ style: "직설적인" })).total).toBe(0);
    expect((await list({ style: "직설적인" })).styleCounts).toEqual(counts);
    const { styleCounts, ...legacyShape } = all;
    expect(styleCounts).toEqual(counts);
    expect(legacyShape).toEqual(
      (await call<ReviewLibraryPage>(null, "public.list_review_library(NULL,'all','',1,10)")).value,
    );
    expect((await call<ReviewLibraryPage>(null, "public.list_review_library_v2()")).value).toEqual(
      all,
    );
  });

  it("filters the complete public set before counting and paginating beyond the first ten rows", async () => {
    const matches: string[] = [];
    for (let i = 0; i < 23; i++) {
      const match = i % 2 === 0;
      const item = await seed({ styles: [match ? "차분한" : "직설적인"] });
      if (match) matches.unshift(item.id);
    }
    const first = await list({ style: "차분한" });
    const second = await list({ style: "차분한", page: 2 });
    const beyond = await list({ style: "차분한", page: 3 });
    expect([first.total, second.total, beyond.total]).toEqual([12, 12, 12]);
    expect([first.items.length, second.items.length, beyond.items.length]).toEqual([10, 2, 0]);
    expect([...first.items, ...second.items].map((r) => r.id)).toEqual(matches);
    expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(12);
    for (const result of [first, second, beyond])
      expect(result.styleCounts).toEqual({
        all: 23,
        styles: { 차분한: 12, 직설적인: 11, 공감하는: 0, 구체적인: 0 },
      });
    expect(await list({ style: "차분한" })).toEqual(first);
  });

  it("combines counselor, concern, style and helpful/followup modes without changing their semantics", async () => {
    const target = await seed({ styles: ["공감하는"] });
    const noVote = await seed({ styles: ["공감하는"] });
    const otherConcern = await seed({ styles: ["공감하는"], concern: "직장" });
    const otherStyle = await seed({ styles: ["직설적인"] });
    const otherCounselor = await seed({ styles: ["공감하는"], counselor: IDS.otherTarotistId });
    for (const item of [target, noVote, otherConcern, otherStyle, otherCounselor]) {
      await followup(item, "2020-01-04T01:00:00Z");
    }
    for (const item of [target, otherConcern, otherStyle, otherCounselor]) await helpful(item);
    const query = { counselor: IDS.tarotistId, concern: "연애", style: "공감하는" };
    expect((await list({ ...query, mode: "helpful" })).items.map((r) => r.id)).toEqual([target.id]);
    expect((await list({ ...query, mode: "helpful" })).styleCounts).toEqual({
      all: 2,
      styles: { 차분한: 0, 직설적인: 1, 공감하는: 1, 구체적인: 0 },
    });
    expect((await list({ ...query, mode: "followup" })).items.map((r) => r.id)).toEqual([
      noVote.id,
      target.id,
    ]);
    expect((await list({ ...query, concern: "가족", mode: "followup" })).total).toBe(0);
    expect((await list({ ...query, mode: "followup" })).styleCounts).toEqual({
      all: 3,
      styles: { 차분한: 0, 직설적인: 1, 공감하는: 2, 구체적인: 0 },
    });
    expect((await list({ ...query, concern: "가족", mode: "followup" })).styleCounts).toEqual({
      all: 0,
      styles: { 차분한: 0, 직설적인: 0, 공감하는: 0, 구체적인: 0 },
    });
    for (const mode of ["all", "helpful", "followup"] as const) {
      const { styleCounts, ...legacyShape } = await list({ mode, concern: "연애", style: "" });
      expect(styleCounts.all).toBe(legacyShape.total);
      expect(legacyShape).toEqual(
        (
          await call<ReviewLibraryPage>(
            null,
            `public.list_review_library(NULL,'${mode}','연애',1,10)`,
          )
        ).value,
      );
    }
  });

  it("excludes hidden, deleted, inactive and non-live rows while keeping a low-rated refunded review", async () => {
    const visible = await seed({ styles: ["구체적인"], rating: 1 });
    const hidden = await seed({ styles: ["구체적인"] });
    const deleted = await seed({ styles: ["구체적인"] });
    const inactive = await seed({ styles: ["구체적인"], counselor: IDS.otherTarotistId });
    const simulation = await seed({ styles: ["구체적인"] });
    const providerTest = await seed({ styles: ["구체적인"] });
    await call(
      IDS.admin,
      `public.moderate_consultation_review('${hidden.id}',true,'합성 검토 사유')`,
    );
    await call(IDS.customerA, `public.delete_booking_review('${deleted.booking}')`);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [
      IDS.otherTarotistId,
    ]);
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    await db.query("UPDATE public.bookings SET payment_environment='simulation' WHERE id=$1", [
      simulation.booking,
    ]);
    await db.query("UPDATE public.bookings SET payment_environment='provider_test' WHERE id=$1", [
      providerTest.booking,
    ]);
    await db.query(
      "UPDATE public.bookings SET status='cancelled',payment_status='refunded' WHERE id=$1",
      [visible.booking],
    );
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    const result = await list({ style: "구체적인" });
    expect(result.total).toBe(1);
    expect(result.items.map((r) => r.id)).toEqual([visible.id]);
    expect(result.items[0].rating).toBe(1);
    expect(result.styleCounts).toEqual({
      all: 1,
      styles: { 차분한: 0, 직설적인: 0, 공감하는: 0, 구체적인: 1 },
    });
    for (const item of [hidden, deleted, inactive, simulation, providerTest]) {
      expect(JSON.stringify(result)).not.toContain(item.id);
    }
  });

  it("keeps ordering, first followup time, elapsed projection and private data unchanged by reads", async () => {
    const old = await seed({ styles: ["차분한"] });
    const recent = await seed({ styles: ["차분한"], rating: 5 });
    await followup(old, "2020-01-04T01:00:00Z", "2020-01-20T01:00:00Z");
    await followup(recent, "2020-01-05T01:00:00Z", "2020-01-05T01:00:00Z");
    await helpful(old);
    await helpful(recent);
    const snapshot = async () => {
      const result: unknown[] = [];
      for (const table of [
        "public.bookings",
        "private.consultation_reviews",
        "private.review_extensions",
        "private.review_helpful",
        "private.community_rank_cache",
        "private.community_policy",
      ])
        result.push(
          (
            await db.query(
              `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]') rows FROM ${table} t`,
            )
          ).rows,
        );
      result.push((await db.query("SELECT private.build_community_rankings('top') value")).rows);
      result.push((await db.query("SELECT private.build_community_rankings('hot') value")).rows);
      return result;
    };
    const before = await snapshot();
    expect((await list({ style: "차분한", mode: "all" })).items.map((r) => r.id)).toEqual([
      recent.id,
      old.id,
    ]);
    expect((await list({ style: "차분한", mode: "helpful" })).items.map((r) => r.id)).toEqual([
      recent.id,
      old.id,
    ]);
    const followups = await list({ style: "차분한", mode: "followup" });
    expect(followups.items.map((r) => r.id)).toEqual([recent.id, old.id]);
    expect(followups.items.find((r) => r.id === old.id)?.consultationElapsed).toEqual({
      basis: "elapsed_24h",
      reviewDays: 2,
      followupDays: 3,
    });
    const publicText = JSON.stringify(followups);
    for (const privateValue of [
      IDS.customerA,
      old.booking,
      recent.booking,
      "customer_id",
      "bookingId",
      "completed_at",
      "hidden_reason",
    ])
      expect(publicText).not.toContain(privateValue);
    expect(await snapshot()).toEqual(before);
  });

  it("retains deterministic id ties and ranks helpful count before creation time", async () => {
    const one = await seed({ styles: ["차분한"] });
    const two = await seed({ styles: ["차분한"] });
    await db.exec("UPDATE private.consultation_reviews SET created_at='2020-01-03T01:00:00Z'");
    await helpful(one);
    await helpful(two);
    const ids = [one.id, two.id].sort().reverse();
    expect((await list({ style: "차분한" })).items.map((r) => r.id)).toEqual(ids);
    expect((await list({ style: "차분한", mode: "helpful" })).items.map((r) => r.id)).toEqual(ids);
    await helpful(one, IDS.unrelatedTarotist);
    expect((await list({ style: "차분한", mode: "helpful" })).items.map((r) => r.id)).toEqual([
      one.id,
      two.id,
    ]);
  });

  it("rejects invalid direct values and has separate, unambiguous legacy/new function signatures", async () => {
    await seed({ styles: ["직설적인"] });
    for (const style of [
      "NULL",
      "'새로운 스타일'",
      "'차분한,직설적인'",
      "'{}'",
      "'42'",
      "'차분한 '",
    ])
      await expect(
        call(null, `public.list_review_library_v2(NULL,'all','',1,10,${style})`),
      ).rejects.toThrow(/Invalid review library/);
    for (const args of [
      "NULL,'highest','',1,10,''",
      "NULL,'all',NULL,1,10,''",
      "NULL,'all','',0,10,''",
      "NULL,'all','',1,21,''",
    ])
      await expect(call(null, `public.list_review_library_v2(${args})`)).rejects.toThrow(
        /Invalid review library/,
      );
    await expect(
      call(null, "public.list_review_library_v2(NULL,'all','',1,10,42)"),
    ).rejects.toThrow(/does not exist/);
    await expect(
      call(null, "public.list_review_library_v2(NULL,'all','',1,10,ARRAY['차분한'])"),
    ).rejects.toThrow(/does not exist/);
    const functions = await db.query<{ name: string; arguments: number }>(
      "SELECT proname name,pronargs arguments FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('list_review_library','list_review_library_v2') ORDER BY proname",
    );
    expect(functions.rows).toEqual([
      { name: "list_review_library", arguments: 5 },
      { name: "list_review_library_v2", arguments: 6 },
    ]);
    const named = (
      await call<ReviewLibraryPage>(
        null,
        "public.list_review_library_v2(_style=>'직설적인',_size=>10,_page=>1,_concern=>'',_mode=>'all',_tarotist_id=>NULL)",
      )
    ).value;
    expect(named.total).toBe(1);
    expect(
      (await call<ReviewLibraryPage>(null, "public.list_review_library(NULL,'all','',1,10)")).value
        .total,
    ).toBe(1);
  });

  it("allows anon/authenticated public reads, preserves trusted owner/search_path, and grants no service bypass or table access", async () => {
    const item = await seed({ styles: ["차분한"] });
    for (const actor of [null, IDS.customerB, IDS.admin])
      expect((await list({ style: "차분한" }, actor)).items.map((r) => r.id)).toEqual([item.id]);
    const acl = await db.query<{
      anon: boolean;
      authenticated: boolean;
      service: boolean;
      definer: boolean;
      volatility: string;
      same_owner: boolean;
      trusted_owner: boolean;
      config: string[];
    }>(
      `SELECT has_function_privilege('anon',oid,'EXECUTE') anon,
        has_function_privilege('authenticated',oid,'EXECUTE') authenticated,
        has_function_privilege('service_role',oid,'EXECUTE') service,
        prosecdef definer,provolatile volatility,
        proowner=(SELECT proowner FROM pg_proc WHERE oid='public.list_review_library(uuid,text,text,integer,integer)'::regprocedure) same_owner,
        pg_get_userbyid(proowner) NOT IN ('anon','authenticated','service_role') trusted_owner,proconfig config
       FROM pg_proc WHERE oid='${signature}'::regprocedure`,
    );
    expect(acl.rows[0]).toMatchObject({
      anon: true,
      authenticated: true,
      service: false,
      definer: true,
      volatility: "s",
      same_owner: true,
      trusted_owner: true,
    });
    expect(acl.rows[0].config).toEqual(["search_path=pg_catalog, public, private, pg_temp"]);
    for (const actor of [null, IDS.customerB, IDS.admin]) {
      await expect(asUser(db, actor, "SELECT * FROM private.consultation_reviews")).rejects.toThrow(
        /permission denied/,
      );
      await expect(asUser(db, actor, "SELECT * FROM private.review_extensions")).rejects.toThrow(
        /permission denied/,
      );
      await expect(call(actor, `private.review_extension_json('${item.id}')`)).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});
