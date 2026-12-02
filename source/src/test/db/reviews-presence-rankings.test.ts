import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { Discovery, OwnReview, PublicReview, ReviewPage } from "@/lib/community-types";

type RpcResult = Discovery &
  Omit<ReviewPage, "items"> &
  OwnReview & {
    items: (PublicReview & { replyHistory: unknown[]; reports: unknown[] })[];
    duplicate: boolean;
    canModerate: boolean;
    status: string;
    completedAt: string | null;
  };

let db: PGlite;
let sequence = 1;
const otherBooking = "30000000-0000-4000-8000-000000000099";

beforeEach(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await db.exec(migrationSql("20261026030000_reviews_presence_rankings.sql"));
  await db.exec(migrationSql("20261027010000_rank_cache_safeupdate.sql"));
  sequence = 1;
});
afterEach(async () => {
  await db?.close();
});

async function completedBooking({
  user = IDS.customerA,
  counselor = IDS.tarotistId,
  status = "completed",
  environment = "live",
  observed = "now()-interval '1 day'",
  id = `30000000-0000-4000-9000-${String(sequence).padStart(12, "0")}`,
}: {
  user?: string;
  counselor?: string;
  status?: string;
  environment?: string;
  observed?: string;
  id?: string;
} = {}) {
  sequence += 1;
  // Explicit synthetic historical fixture, not evidence of an actual completed
  // consultation. Runtime permissions/guard checks are exercised separately.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  try {
    await db.query(
      `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at)
      VALUES($1,$2,$3,current_date-$4::integer,'10:00',30,30000,1,$5::public.booking_status,'paid',$6,${observed})`,
      [id, user, counselor, sequence + 10, status, environment],
    );
  } finally {
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  }
  return id;
}
async function jsonRpc(user: string | null, sql: string) {
  const result = await asUser(db, user, `SELECT ${sql} AS value`);
  return (result.rows[0] as { value: RpcResult }).value;
}
async function save(
  user: string,
  booking: string,
  rating: number,
  body = "실제 상담 경험에 대한 합성 후기",
) {
  return jsonRpc(user, `public.save_booking_review('${booking}',${rating},'${body}')`);
}

describe("consultation reviews: real SQL authorization, privacy and aggregate rules", () => {
  it("requires elapsed completed owned live consultation and rejects direct status/time writes", async () => {
    const booking = await completedBooking();
    await expect(save(IDS.customerB, booking, 5)).rejects.toThrow(/owner/);
    await expect(save(IDS.customerA, booking, 6)).rejects.toThrow(/Invalid review/);
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.consultation_reviews"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `UPDATE public.bookings SET completed_at=now() WHERE id='${booking}'`,
      ),
    ).rejects.toThrow();
    const pending = await completedBooking({ status: "confirmed" });
    await expect(save(IDS.customerA, pending, 4)).rejects.toThrow(/completed/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `UPDATE public.bookings SET status='completed' WHERE id='${pending}'`,
      ),
    ).rejects.toThrow();
    const synthetic = await completedBooking({ environment: "simulation" });
    await expect(save(IDS.customerA, synthetic, 4)).rejects.toThrow(/non-test/);
    const self = await completedBooking({ user: IDS.tarotist });
    await expect(save(IDS.tarotist, self, 5)).rejects.toThrow(/non-test/);
    const saved = await save(IDS.customerA, booking, 2, "<script>alert(1)</script>");
    expect(saved.rating).toBe(2);
    const publicPage = await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`);
    expect(publicPage.stats).toEqual({ count: 1, averageRating: 2 });
    expect(publicPage.items[0].body).toBe("<script>alert(1)</script>");
    expect(JSON.stringify(publicPage)).not.toContain(booking);
    expect(JSON.stringify(publicPage)).not.toContain(IDS.customerA);
    expect(JSON.stringify(publicPage)).not.toContain("example.invalid");
  });

  it("keeps one booking slot across retries/delete/recreate and preserves moderation", async () => {
    const booking = await completedBooking();
    const first = await save(IDS.customerA, booking, 1);
    const retry = await save(IDS.customerA, booking, 1);
    expect(retry.id).toBe(first.id);
    await jsonRpc(
      IDS.admin,
      `public.moderate_consultation_review('${first.id}',true,'개인정보가 포함되어 숨김 처리')`,
    );
    await expect(
      jsonRpc(
        IDS.ops,
        `public.moderate_consultation_review('${first.id}',false,'열람자는 변경할 수 없음')`,
      ),
    ).rejects.toThrow(/Administrator/);
    await expect(
      jsonRpc(IDS.customerB, `public.delete_booking_review('${booking}')`),
    ).rejects.toThrow(/Not permitted/);
    await jsonRpc(IDS.customerA, `public.delete_booking_review('${booking}')`);
    const tombstone = await db.query(
      "SELECT rating,body,reply,deleted_at FROM private.consultation_reviews",
    );
    expect(tombstone.rows[0]).toMatchObject({ rating: null, body: null, reply: null });
    expect((tombstone.rows[0] as { deleted_at: unknown }).deleted_at).not.toBeNull();
    const recreated = await save(IDS.customerA, booking, 2);
    expect(recreated).toMatchObject({ id: first.id, hidden: true });
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats.count,
    ).toBe(0);
    await jsonRpc(
      IDS.admin,
      `public.moderate_consultation_review('${first.id}',false,'개인정보 수정 확인 후 공개 복원')`,
    );
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats.count,
    ).toBe(1);
    await db.exec(
      `UPDATE public.bookings SET payment_status='refunded',refund_amount=30000 WHERE id='${booking}'`,
    );
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats
        .averageRating,
    ).toBe(2);
  });

  it("limits reports without auto-hiding and limits official replies to the assigned counselor", async () => {
    const booking = await completedBooking();
    const review = await save(IDS.customerA, booking, 1);
    const report = await jsonRpc(
      IDS.customerB,
      `public.report_consultation_review('${review.id}','privacy','개인정보 노출 여부를 검토해주세요')`,
    );
    expect(report.duplicate).toBe(false);
    expect(
      (
        await jsonRpc(
          IDS.customerB,
          `public.report_consultation_review('${review.id}','privacy','같은 신고를 다시 제출합니다')`,
        )
      ).duplicate,
    ).toBe(true);
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats.count,
    ).toBe(1);
    await expect(
      jsonRpc(
        IDS.unrelatedTarotist,
        `public.reply_to_consultation_review('${review.id}','문의 감사합니다')`,
      ),
    ).rejects.toThrow(/Not permitted/);
    await jsonRpc(
      IDS.tarotist,
      `public.reply_to_consultation_review('${review.id}','의견 감사합니다')`,
    );
    await jsonRpc(
      IDS.tarotist,
      `public.reply_to_consultation_review('${review.id}','의견을 확인했습니다')`,
    );
    const workspace = await jsonRpc(
      IDS.tarotist,
      `public.list_counselor_reviews('${IDS.tarotistId}')`,
    );
    expect(workspace.items[0].replyHistory).toHaveLength(2);
    expect(workspace.items[0].reply).toBe("의견을 확인했습니다");
    const moderation = await jsonRpc(IDS.ops, "public.list_review_moderation()");
    expect(moderation.canModerate).toBe(false);
    expect(moderation.items[0].reports).toHaveLength(1);
  });

  it("paginates stably and updates public means/distribution after edits and deletion", async () => {
    const first = await completedBooking();
    const second = await completedBooking({ user: IDS.customerB });
    await save(IDS.customerA, first, 5);
    await save(IDS.customerB, second, 1);
    const high = await jsonRpc(
      null,
      `public.list_tarotist_reviews('${IDS.tarotistId}','highest',1,1)`,
    );
    const low = await jsonRpc(
      null,
      `public.list_tarotist_reviews('${IDS.tarotistId}','lowest',1,1)`,
    );
    expect(high.items[0].rating).toBe(5);
    expect(low.items[0].rating).toBe(1);
    expect(high.stats).toEqual({ count: 2, averageRating: 3 });
    expect(high.distribution.map((row: { count: number }) => row.count)).toEqual([1, 0, 0, 0, 1]);
    await save(IDS.customerA, first, 3);
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats
        .averageRating,
    ).toBe(2);
    await jsonRpc(IDS.customerB, `public.delete_booking_review('${second}')`);
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats,
    ).toEqual({ count: 1, averageRating: 3 });
  });

  it("enforces the daily report limit across different reviews and does not penalize duplicates", async () => {
    const reviews: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      reviews.push((await save(IDS.customerA, await completedBooking(), 3)).id);
    }
    for (const review of reviews.slice(0, 5)) {
      await jsonRpc(
        IDS.customerB,
        `public.report_consultation_review('${review}','other','검토가 필요한 합성 테스트 신고')`,
      );
    }
    expect(
      (
        await jsonRpc(
          IDS.customerB,
          `public.report_consultation_review('${reviews[0]}','other','같은 신고의 안전한 재시도')`,
        )
      ).duplicate,
    ).toBe(true);
    await expect(
      jsonRpc(
        IDS.customerB,
        `public.report_consultation_review('${reviews[5]}','other','여섯 번째 신고는 제한되어야 함')`,
      ),
    ).rejects.toThrow(/Daily report limit/);
    expect(
      (await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).stats.count,
    ).toBe(6);
  });
});

describe("trusted completion and expiring multi-session counselor presence", () => {
  it("records a trusted completion once and excludes unknown historical timestamps from HOT", async () => {
    const booking = await completedBooking({ status: "confirmed", observed: "NULL" });
    await expect(
      jsonRpc(IDS.customerA, `public.complete_booking_consultation('${booking}')`),
    ).rejects.toThrow(/Not permitted/);
    const done = await jsonRpc(IDS.tarotist, `public.complete_booking_consultation('${booking}')`);
    expect(done.status).toBe("completed");
    expect(done.completedAt).not.toBeNull();
    expect(
      (await jsonRpc(IDS.tarotist, `public.complete_booking_consultation('${booking}')`))
        .completedAt,
    ).toBe(done.completedAt);
    const legacy = await completedBooking({ observed: "NULL", id: otherBooking });
    await save(IDS.customerA, legacy, 4);
    expect((await jsonRpc(null, "public.get_tarotist_discovery()")).hot.items).toEqual([]);
  });

  it("uses server TTL and separate sessions, rejects takeover and ended-session resurrection", async () => {
    const first = "40000000-0000-4000-8000-000000000001";
    const second = "40000000-0000-4000-8000-000000000002";
    await expect(
      jsonRpc(
        IDS.customerA,
        `public.heartbeat_tarotist_presence('${first}','${IDS.tarotistId}','online')`,
      ),
    ).rejects.toThrow(/Not permitted/);
    await jsonRpc(
      IDS.tarotist,
      `public.heartbeat_tarotist_presence('${first}','${IDS.tarotistId}','online')`,
    );
    await jsonRpc(
      IDS.tarotist,
      `public.heartbeat_tarotist_presence('${second}','${IDS.tarotistId}','away')`,
    );
    expect((await jsonRpc(null, "public.get_tarotist_discovery()")).presence[0].presence).toBe(
      "online",
    );
    await expect(
      jsonRpc(
        IDS.unrelatedTarotist,
        `public.heartbeat_tarotist_presence('${first}','${IDS.otherTarotistId}','online')`,
      ),
    ).rejects.toThrow(/unavailable/);
    await jsonRpc(IDS.tarotist, `public.end_tarotist_presence('${first}')`);
    expect((await jsonRpc(null, "public.get_tarotist_discovery()")).presence[0].presence).toBe(
      "away",
    );
    await expect(
      jsonRpc(
        IDS.tarotist,
        `public.heartbeat_tarotist_presence('${first}','${IDS.tarotistId}','online')`,
      ),
    ).rejects.toThrow(/unavailable/);
    await db.exec(
      "UPDATE private.tarotist_presence_sessions SET heartbeat_at=now()-interval '181 seconds'",
    );
    expect((await jsonRpc(null, "public.get_tarotist_discovery()")).presence).toEqual([]);
  });

  it("rejects an in-flight first heartbeat when logout reached the database first", async () => {
    const session = "40000000-0000-4000-8000-000000000008";
    await jsonRpc(IDS.tarotist, `public.end_tarotist_presence('${session}')`);
    await expect(
      jsonRpc(
        IDS.tarotist,
        `public.heartbeat_tarotist_presence('${session}','${IDS.tarotistId}','online')`,
      ),
    ).rejects.toThrow(/unavailable/);
    expect((await jsonRpc(null, "public.get_tarotist_discovery()")).presence).toEqual([]);
  });
});

describe("HOT/TOP sample math and cache invalidation", () => {
  it("invalidates both cache kinds on reviews, completion and counselor visibility without granting direct access", async () => {
    // PGlite checks behavior and privileges. The actual safeupdate extension is
    // exercised separately through the official isolated Supabase API.
    const completed = await completedBooking();
    const pending = await completedBooking({ status: "confirmed", observed: "NULL" });
    const cache = async () =>
      (await db.query("SELECT kind,dirty FROM private.community_rank_cache ORDER BY kind")).rows;
    const refreshed = async () => {
      await jsonRpc(null, "public.get_tarotist_discovery()");
      expect(await cache()).toEqual([
        { kind: "hot", dirty: false },
        { kind: "top", dirty: false },
      ]);
    };
    const invalidated = async () =>
      expect(await cache()).toEqual([
        { kind: "hot", dirty: true },
        { kind: "top", dirty: true },
      ]);

    await refreshed();
    await expect(save(IDS.customerB, completed, 1)).rejects.toThrow(/owner/);
    expect(await cache()).toEqual([
      { kind: "hot", dirty: false },
      { kind: "top", dirty: false },
    ]);
    await save(IDS.customerA, completed, 5);
    await invalidated();

    await refreshed();
    await jsonRpc(IDS.tarotist, `public.complete_booking_consultation('${pending}')`);
    await invalidated();

    await refreshed();
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    await invalidated();
    expect(
      (
        await db.query(`SELECT role,has_function_privilege(role,
          'private.invalidate_community_rankings()','EXECUTE') AS allowed
          FROM (VALUES ('anon'),('authenticated'),('service_role')) AS roles(role)
          ORDER BY role`)
      ).rows,
    ).toEqual([
      { role: "anon", allowed: false },
      { role: "authenticated", allowed: false },
      { role: "service_role", allowed: false },
    ]);
    await expect(
      asUser(
        db,
        IDS.customerA,
        "UPDATE private.community_rank_cache SET dirty=false WHERE kind='hot'",
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("preserves public historical reviews without inventing their completion order for TOP", async () => {
    for (const user of [IDS.customerA, IDS.customerB, IDS.admin, IDS.ops, IDS.unrelatedTarotist]) {
      await save(user, await completedBooking({ user, observed: "NULL" }), 5);
    }
    const page = await jsonRpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`);
    expect(page.stats).toEqual({ count: 5, averageRating: 5 });
    const discovery = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(discovery.top.items).toEqual([]);
    expect(discovery.hot.items).toEqual([]);
  });
  it("counts unique real customers and chooses their latest completion, never latest edit", async () => {
    const customers = Array.from(
      { length: 6 },
      (_, i) => `50000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    );
    for (const [index, user] of customers.entries()) {
      await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [
        user,
        `review-${index}@example.invalid`,
      ]);
      const booking = await completedBooking({ user });
      await save(user, booking, index === 5 ? 1 : 5);
    }
    const older = await completedBooking({
      user: customers[0],
      observed: "now()-interval '2 days'",
    });
    await save(customers[0], older, 1);
    // Editing an older consultation cannot replace its newer representative.
    await save(customers[0], older, 2);
    const discovery = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(discovery.hot.items[0].hotCustomers).toBe(6);
    expect(discovery.top.items[0].rankingCustomers).toBe(6);
    expect(discovery.top.items[0].reviewCount).toBe(7);
    expect(discovery.top.items[0].adjustedScore).toBeCloseTo(26 / 6, 8);
    expect(discovery.policy).toMatchObject({
      priorWeight: 10,
      topMinCustomers: 5,
      hotRefreshSeconds: 300,
      topRefreshSeconds: 86400,
    });
    expect(JSON.stringify(discovery)).not.toContain(customers[0]);
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    const deactivated = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(deactivated.hot.items).toEqual([]);
    expect(deactivated.top.items).toEqual([]);
  });

  it("excludes simulation, unknown completion time, future and older-than-window from HOT", async () => {
    await completedBooking({ user: IDS.customerA });
    await completedBooking({ user: IDS.customerB });
    await completedBooking({ user: IDS.admin, environment: "simulation" });
    await completedBooking({ user: IDS.ops, observed: "NULL" });
    await completedBooking({ user: IDS.unrelatedTarotist, observed: "now()-interval '8 days'" });
    await completedBooking({ user: IDS.tarotist, observed: "now()+interval '1 day'" });
    const result = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(result.hot.items).toEqual([]);
    expect(result.top.items).toEqual([]);
  });

  it("uses the same representative population for C and R, then unrounded adjusted-score order", async () => {
    // A: five distinct customers at 5. B: ten at 4. C=(25+40)/15=13/3.
    // A adjusted=41/9=4.555..., B adjusted=25/6=4.166... despite more B reviews.
    for (let index = 0; index < 15; index += 1) {
      const user = `60000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [
        user,
        `math-${index}@example.invalid`,
      ]);
      const booking = await completedBooking({
        user,
        counselor: index < 5 ? IDS.tarotistId : IDS.otherTarotistId,
      });
      await save(user, booking, index < 5 ? 5 : 4);
    }
    const result = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(result.top.items.map((item) => item.tarotistId)).toEqual([
      IDS.tarotistId,
      IDS.otherTarotistId,
    ]);
    expect(result.top.items[0].adjustedScore).toBeCloseTo(41 / 9, 12);
    expect(result.top.items[1].adjustedScore).toBeCloseTo(25 / 6, 12);
    expect(result.hot.items.map((item) => item.hotCustomers)).toEqual([10, 5]);
    expect(result.policy.refreshMode).toBe("on-read");
  });

  it("retains the last snapshot with an explicit stale marker when refresh fails", async () => {
    for (const user of [IDS.customerA, IDS.customerB, IDS.admin]) await completedBooking({ user });
    const first = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(first.hot.items).toHaveLength(1);
    await db.exec(`CREATE OR REPLACE FUNCTION private.build_community_rankings(_kind text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic refresh failure'; END $$;
      UPDATE private.community_rank_cache SET dirty=true;`);
    const failed = await jsonRpc(null, "public.get_tarotist_discovery()");
    expect(failed.hot).toMatchObject({
      items: first.hot.items,
      generatedAt: first.hot.generatedAt,
      stale: true,
      error: "ranking_refresh_failed",
    });
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    expect((await jsonRpc(null, "public.get_tarotist_discovery()")).hot.items).toEqual([]);
  });
});
