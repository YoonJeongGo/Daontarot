import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { ReviewExtensionEditor } from "@/lib/review-extensions.types";
import type { ReviewPage } from "@/lib/community-types";

let db: PGlite, reviewId: string;
const bookingId = "30000000-0000-4000-9000-000000000108";
async function rpc<T = ReviewExtensionEditor>(user: string | null, call: string) {
  return (await asUser(db, user, `SELECT ${call} value`)).rows[0] as { value: T };
}
const tags = (revision: number, concerns = "ARRAY['연애']", styles = "ARRAY['차분한']") =>
  `public.save_review_metadata('${reviewId}',${concerns}::text[],${styles}::text[],${revision})`;
const followup = (revision: number, body = "상담 이후 경험을 남기는 합성 후속 후기") =>
  `public.save_review_followup('${reviewId}','${body}',${revision})`;
const page = (extra = "") => `public.list_tarotist_review_extensions('${IDS.tarotistId}'${extra})`;
beforeEach(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await db.exec(migrationSql("20261026030000_reviews_presence_rankings.sql"));
  await db.exec(migrationSql("20261027010000_rank_cache_safeupdate.sql"));
  await db.exec(migrationSql("20261027070000_reference_review_extensions.sql"));
  // Deliberate PGlite fixture, never a real Auth/session or external integration claim.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  await db.query(
    `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at) VALUES($1,$2,$3,current_date-5,'10:00',30,30000,1,'completed','paid','live',now()-interval '4 days')`,
    [bookingId, IDS.customerA, IDS.tarotistId],
  );
  await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  reviewId = (
    await rpc<{ id: string }>(
      IDS.customerA,
      `public.save_booking_review('${bookingId}',1,'합성 낮은 별점 후기')`,
    )
  ).value.id;
});
afterEach(async () => db?.close());

describe("additive review extensions SQL", () => {
  it("rejects whitespace-only followup text in direct RPC and the table constraint", async () => {
    await expect(rpc(IDS.customerA, followup(0, "\t\n\r  "))).rejects.toThrow(/Invalid followup/);
    await expect(
      db.query("INSERT INTO private.review_extensions(review_id,followup_body) VALUES($1,$2)", [
        reviewId,
        "\t\n\r  ",
      ]),
    ).rejects.toThrow(/check constraint/);
  });
  it("denies anonymous/other-owner writes and direct private reads; counselor/ops inspection is read-only", async () => {
    await expect(rpc(null, tags(0))).rejects.toThrow();
    await expect(rpc(IDS.customerB, tags(0))).rejects.toThrow(/owner/);
    await expect(rpc(IDS.admin, followup(0))).rejects.toThrow(/owner/);
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.review_extensions"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      rpc(IDS.unrelatedTarotist, `public.get_review_extensions('${reviewId}')`),
    ).rejects.toThrow(/Not permitted/);
    expect(
      (await rpc(IDS.tarotist, `public.get_review_extensions('${reviewId}')`)).value.canEdit,
    ).toBe(false);
    expect((await rpc(IDS.ops, `public.get_review_extensions('${reviewId}')`)).value.canEdit).toBe(
      false,
    );
  });
  it("adds one unscored followup, enforces revision conflicts and preserves star/HOT/TOP aggregates", async () => {
    const before = (
      await rpc<ReviewPage>(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)
    ).value;
    const topBefore = (await db.query("SELECT private.build_community_rankings('top') value")).rows;
    const first = (await rpc(IDS.customerA, followup(0))).value;
    expect(first.revision).toBe(1);
    expect((await rpc(IDS.customerA, followup(0))).value.revision).toBe(1);
    await expect(rpc(IDS.customerA, followup(0, "오래된 탭이 덮어쓰려는 글"))).rejects.toThrow(
      /revision conflict/,
    );
    await rpc(IDS.customerA, tags(1));
    const after = (await rpc<ReviewPage>(null, page())).value;
    expect(after.stats).toEqual(before.stats);
    expect(after.distribution).toEqual(before.distribution);
    expect((await db.query("SELECT private.build_community_rankings('top') value")).rows).toEqual(
      topBefore,
    );
    expect(after.items[0].followup?.body).toContain("합성 후속 후기");
    expect(JSON.stringify(after)).not.toContain(IDS.customerA);
    expect(JSON.stringify(after)).not.toContain(bookingId);
  });
  it("stores distinct curated tags, filters independently of global averages and keeps pagination stable", async () => {
    const saved = (await rpc(IDS.customerA, tags(0, "ARRAY['연애','연애','가족']"))).value;
    expect(saved.concernTags).toEqual(["가족", "연애"]);
    await expect(rpc(IDS.customerA, tags(1, "ARRAY['고객의 민감한 검색문장']"))).rejects.toThrow(
      /Invalid review tags/,
    );
    await expect(rpc(IDS.customerA, tags(1, "ARRAY['연애','가족','직장','금전']"))).rejects.toThrow(
      /Invalid review tags/,
    );
    const filtered = (await rpc<ReviewPage>(null, page(",'lowest',1,10,'직장','',false"))).value;
    expect(filtered.matchingCount).toBe(0);
    expect(filtered.items).toEqual([]);
    expect(filtered.stats.count).toBe(1);
    const matched = (await rpc<ReviewPage>(null, page(",'highest',1,1,'연애','차분한',false")))
      .value;
    expect(matched.matchingCount).toBe(1);
    expect(matched.items[0].id).toBe(reviewId);
    expect(
      (await rpc<ReviewPage>(null, page(",'highest',2,1,'연애','차분한',false"))).value.items,
    ).toEqual([]);
  });
  it("sets and unsets helpful votes idempotently, rejects self/counselor votes, returns only caller's flag", async () => {
    await expect(
      rpc(IDS.customerA, `public.set_review_helpful('${reviewId}',true)`),
    ).rejects.toThrow(/unavailable/);
    await expect(
      rpc(IDS.tarotist, `public.set_review_helpful('${reviewId}',true)`),
    ).rejects.toThrow(/unavailable/);
    for (let i = 0; i < 2; i++)
      expect(
        (await rpc(IDS.customerB, `public.set_review_helpful('${reviewId}',true)`)).value
          .helpfulCount,
      ).toBe(1);
    expect(
      (await rpc<ReviewPage>(IDS.customerB, page(",'helpful'"))).value.items[0].helpfulByMe,
    ).toBe(true);
    expect((await rpc<ReviewPage>(null, page())).value.items[0].helpfulByMe).toBe(false);
    expect(
      (await rpc(IDS.customerB, `public.set_review_helpful('${reviewId}',false)`)).value
        .helpfulCount,
    ).toBe(0);
    expect(
      (await rpc(IDS.customerB, `public.set_review_helpful('${reviewId}',false)`)).value
        .helpfulCount,
    ).toBe(0);
  });
  it("keeps low-star/refunded reviews visible, hides/restores their extensions together, erases child text when the parent is deleted", async () => {
    await rpc(IDS.customerA, followup(0));
    await rpc(IDS.customerA, tags(1));
    await rpc(IDS.customerB, `public.set_review_helpful('${reviewId}',true)`);
    // Isolated synthetic after-consultation refund fixture; no payment API is called.
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    await db.query(
      "UPDATE public.bookings SET payment_status='refunded',status='cancelled' WHERE id=$1",
      [bookingId],
    );
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    expect((await rpc<ReviewPage>(null, page())).value.items).toHaveLength(1);
    await rpc(IDS.customerA, followup(2, "환불 이후에도 숨기지 않는 합성 경험"));
    await rpc(
      IDS.admin,
      `public.moderate_consultation_review('${reviewId}',true,'합성 개인정보 검토 사유')`,
    );
    expect((await rpc<ReviewPage>(null, page())).value.items).toEqual([]);
    await expect(
      rpc(IDS.customerB, `public.set_review_helpful('${reviewId}',true)`),
    ).rejects.toThrow();
    expect(
      (await rpc(IDS.admin, `public.get_review_extensions('${reviewId}')`)).value.followup?.body,
    ).toContain("환불 이후");
    await rpc(
      IDS.admin,
      `public.moderate_consultation_review('${reviewId}',false,'합성 개인정보 수정 확인')`,
    );
    expect((await rpc<ReviewPage>(null, page())).value.items[0].helpfulCount).toBe(1);
    await rpc(IDS.customerA, `public.delete_booking_review('${bookingId}')`);
    const stored = (
      await db.query(
        "SELECT concern_tags,style_tags,followup_body FROM private.review_extensions WHERE review_id=$1",
        [reviewId],
      )
    ).rows[0];
    expect(stored).toEqual({ concern_tags: [], style_tags: [], followup_body: null });
    expect(
      (
        await db.query(
          "SELECT count(*)::integer n FROM private.review_helpful WHERE review_id=$1",
          [reviewId],
        )
      ).rows[0],
    ).toEqual({ n: 0 });
  });
  it("deletes only followup text, keeps original rating, and preserves stale-write protection", async () => {
    await rpc(IDS.customerA, followup(0));
    await expect(
      rpc(IDS.customerA, `public.delete_review_followup('${reviewId}',0)`),
    ).rejects.toThrow(/revision conflict/);
    await rpc(IDS.customerA, `public.delete_review_followup('${reviewId}',1)`);
    const result = (await rpc<ReviewPage>(null, page())).value;
    expect(result.items[0].followup).toBeNull();
    expect(result.items[0].rating).toBe(1);
    expect(result.stats.count).toBe(1);
    await expect(rpc(IDS.customerA, followup(1))).rejects.toThrow(/revision conflict/);
    expect(
      (await rpc(IDS.customerA, `public.delete_review_followup('${reviewId}',1)`)).value,
    ).toMatchObject({ deleted: true });
  });
  it("keeps a blocked customer's existing low-star review and followup rights", async () => {
    await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
    await rpc(
      IDS.tarotist,
      `public.set_tarotist_customer_block('${IDS.tarotistId}','${IDS.customerA}',true,'safety','합성 차단 경계 검사',NULL)`,
    );
    await rpc(IDS.customerA, followup(0, "차단 후에도 기존 상담 경험을 남깁니다"));
    const result = (await rpc<ReviewPage>(null, page())).value;
    expect(result.items).toHaveLength(1);
    expect(result.items[0].rating).toBe(1);
    expect(result.items[0].followup?.body).toContain("차단 후에도");
    expect(result.stats.count).toBe(1);
  });
});
