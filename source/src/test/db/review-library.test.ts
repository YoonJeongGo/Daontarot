import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { OwnLibraryReview, ReviewLibraryPage } from "@/lib/review-library.types";

let db: PGlite;
let sequence: number;
async function rpc<T = ReviewLibraryPage>(actor: string | null, call: string) {
  return (await asUser(db, actor, `SELECT ${call} AS value`)).rows[0] as { value: T };
}
async function review(user = IDS.customerA, rating = 1, counselor = IDS.tarotistId) {
  const booking = `30000000-0000-4000-9000-${String(++sequence).padStart(12, "0")}`;
  // Isolated PGlite historical fixtures. This is not a real payment or Auth session.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  await db.query(
    `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at)
   VALUES($1,$2,$3,current_date-$4::integer,'10:00',30,30000,1,'completed','paid','live',now()-interval '1 day')`,
    [booking, user, counselor, sequence + 3],
  );
  await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  const result = (
    await rpc<{ id: string }>(
      user,
      `public.save_booking_review('${booking}',${rating},'합성 후기 ${sequence}')`,
    )
  ).value;
  return { id: result.id, booking, user };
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
  ])
    await db.exec(migrationSql(file));
});
afterEach(async () => db?.close());
describe("review library SQL permissions and selection", () => {
  it("requires an authenticated owner and does not let counselor/admin enumerate another customer's private list", async () => {
    const own = await review();
    const other = await review(IDS.customerB, 5);
    await expect(rpc(null, "public.list_my_consultation_reviews()")).rejects.toThrow();
    for (const actor of [IDS.admin, IDS.ops, IDS.tarotist, IDS.unrelatedTarotist])
      expect((await rpc(actor, "public.list_my_consultation_reviews()")).value.total).toBe(0);
    const result = (
      await rpc<ReviewLibraryPage<OwnLibraryReview>>(
        IDS.customerA,
        "public.list_my_consultation_reviews()",
      )
    ).value;
    expect(result.items.map((r) => r.id)).toEqual([own.id]);
    expect(result.items[0]).toMatchObject({ bookingId: own.booking, hidden: false, canEdit: true });
    expect(JSON.stringify(result)).not.toContain(other.booking);
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.consultation_reviews"),
    ).rejects.toThrow(/permission denied/);
  });
  it("uses a one-vote threshold without excluding low ratings or changing original aggregates", async () => {
    const low = await review();
    await review(IDS.customerA, 5);
    const before = (await rpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).value;
    expect((await rpc(null, "public.list_review_library(NULL,'helpful')")).value.items).toEqual([]);
    await rpc(IDS.customerB, `public.set_review_helpful('${low.id}',true)`);
    const selected = (await rpc(null, "public.list_review_library(NULL,'helpful')")).value;
    expect(selected.items).toHaveLength(1);
    expect(selected.items[0].rating).toBe(1);
    expect((await rpc(null, `public.list_tarotist_reviews('${IDS.tarotistId}')`)).value).toEqual(
      before,
    );
    expect(JSON.stringify(selected)).not.toContain(low.booking);
    expect(JSON.stringify(selected)).not.toContain(IDS.customerA);
  });
  it("keeps hidden and inactive reviews in the owner's list but excludes them publicly, with deletion removing them from both", async () => {
    const item = await review();
    await rpc(IDS.customerA, `public.save_review_followup('${item.id}','합성 후속 경험',0)`);
    await rpc(
      IDS.admin,
      `public.moderate_consultation_review('${item.id}',true,'합성 개인정보 검토 사유')`,
    );
    expect((await rpc(null, "public.list_review_library()")).value.total).toBe(0);
    expect(
      (await rpc(IDS.customerA, "public.list_my_consultation_reviews('hidden')")).value.total,
    ).toBe(1);
    await rpc(
      IDS.admin,
      `public.moderate_consultation_review('${item.id}',false,'합성 검토 후 복원')`,
    );
    expect((await rpc(null, "public.list_review_library()")).value.total).toBe(1);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    expect((await rpc(null, "public.list_review_library()")).value.total).toBe(0);
    expect(
      (await rpc(IDS.customerA, "public.list_my_consultation_reviews('hidden')")).value.total,
    ).toBe(0);
    expect(
      (
        await rpc<ReviewLibraryPage<OwnLibraryReview>>(
          IDS.customerA,
          "public.list_my_consultation_reviews('followup')",
        )
      ).value.items[0].tarotistActive,
    ).toBe(false);
    await rpc(IDS.customerA, `public.delete_booking_review('${item.booking}')`);
    expect((await rpc(IDS.customerA, "public.list_my_consultation_reviews()")).value.total).toBe(0);
  });
  it("returns the requested empty page and the remaining owner total after the eleventh review is deleted", async () => {
    for (let count = 0; count < 11; count++) await review();
    const second = async () =>
      (
        await rpc<ReviewLibraryPage<OwnLibraryReview>>(
          IDS.customerA,
          "public.list_my_consultation_reviews('all',2,10)",
        )
      ).value;
    const before = await second();
    expect(before).toMatchObject({ total: 11, page: 2, size: 10 });
    expect(before.items).toHaveLength(1);
    await rpc(IDS.customerA, `public.delete_booking_review('${before.items[0].bookingId}')`);
    expect(await second()).toMatchObject({ total: 10, page: 2, items: [] });
    expect(
      (await rpc(IDS.customerA, "public.list_my_consultation_reviews('all',1,10)")).value.items,
    ).toHaveLength(10);
    expect(
      (await rpc(IDS.customerB, "public.list_my_consultation_reviews('all',2,10)")).value,
    ).toMatchObject({ total: 0, page: 2, items: [] });
  });
  it("filters concerns and followups, and keeps deterministic pagination without leaking owner or booking identifiers", async () => {
    const one = await review();
    const two = await review();
    await rpc(IDS.customerA, `public.save_review_followup('${one.id}','첫 경험',0)`);
    await rpc(
      IDS.customerA,
      `public.save_review_metadata('${one.id}',ARRAY['연애'],ARRAY['차분한'],1)`,
    );
    const filtered = (await rpc(null, "public.list_review_library(NULL,'followup','연애')")).value;
    expect(filtered.items.map((r) => r.id)).toEqual([one.id]);
    expect(
      (await rpc(null, "public.list_review_library(NULL,'followup','직장')")).value.total,
    ).toBe(0);
    const first = (await rpc(null, "public.list_review_library(NULL,'all','',1,1)")).value;
    const second = (await rpc(null, "public.list_review_library(NULL,'all','',2,1)")).value;
    expect(first.total).toBe(2);
    expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(2);
    expect([first.items[0].id, second.items[0].id]).toContain(two.id);
    expect((await rpc(null, "public.list_review_library(NULL,'all','',1,1)")).value).toEqual(first);
  });
  it("retains a post-consultation refunded review while honestly reporting original-edit eligibility", async () => {
    const item = await review();
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    await db.query(
      "UPDATE public.bookings SET status='cancelled',payment_status='refunded' WHERE id=$1",
      [item.booking],
    );
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    expect((await rpc(null, "public.list_review_library()")).value.items[0].rating).toBe(1);
    expect(
      (
        await rpc<ReviewLibraryPage<OwnLibraryReview>>(
          IDS.customerA,
          "public.list_my_consultation_reviews()",
        )
      ).value.items[0].canEdit,
    ).toBe(false);
    await rpc(IDS.customerA, `public.delete_booking_review('${item.booking}')`);
    expect((await rpc(null, "public.list_review_library()")).value.total).toBe(0);
  });
  it("rejects invalid direct RPC queries and excludes non-live fixtures from both read paths", async () => {
    const item = await review();
    await expect(
      rpc(IDS.customerA, "public.list_my_consultation_reviews('all',0)"),
    ).rejects.toThrow(/Invalid/);
    await expect(rpc(null, "public.list_review_library(NULL,'highest')")).rejects.toThrow(
      /Invalid/,
    );
    await expect(rpc(null, "public.list_review_library(NULL,'all','',1,100)")).rejects.toThrow(
      /Invalid/,
    );
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    await db.query("UPDATE public.bookings SET payment_environment='simulation' WHERE id=$1", [
      item.booking,
    ]);
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    expect((await rpc(null, "public.list_review_library()")).value.total).toBe(0);
    expect((await rpc(IDS.customerA, "public.list_my_consultation_reviews()")).value.total).toBe(0);
  });
});
