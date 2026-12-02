import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { ReviewLibraryPage } from "@/lib/review-library.types";
let db: PGlite;
const booking = "30000000-0000-4000-9000-000000080001";
async function rpc<T>(actor: string | null, call: string) {
  return (await asUser(db, actor, `SELECT ${call} value`)).rows[0] as { value: T };
}
async function seed(completion: string | null = "2026-10-01T01:00:00Z") {
  // Dedicated in-memory historical setup, not a real customer booking/payment.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  await db.query(
    `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at)
    VALUES($1,$2,$3,'2026-10-01','10:00',30,30000,1,'completed','paid','live',$4::timestamptz)`,
    [booking, IDS.customerA, IDS.tarotistId, completion],
  );
  await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  return (
    await rpc<{ id: string }>(
      IDS.customerA,
      `public.save_booking_review('${booking}',1,'완료 시각 구분 합성 후기')`,
    )
  ).value.id;
}
beforeEach(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027070000_reference_review_extensions.sql",
    "20261027130000_reference_review_library.sql",
    "20261030050000_reference_review_elapsed.sql",
  ])
    await db.exec(migrationSql(file));
});
afterEach(async () => db?.close());
describe("public review elapsed periods from actual completion", () => {
  it("counts full elapsed 24 hours across KST midnight and never substitutes calendar days", async () => {
    const rows = await db.query<{ same: number; exact: number; partial: number }>(`SELECT
      private.review_elapsed_days('2026-10-01 23:59+09','2026-10-02 00:01+09','2026-10-04Z') same,
      private.review_elapsed_days('2026-10-01 23:59+09','2026-10-02 23:59+09','2026-10-04Z') exact,
      private.review_elapsed_days('2026-10-01 23:59+09','2026-10-03 23:58+09','2026-10-04Z') partial`);
    expect(rows.rows[0]).toEqual({ same: 0, exact: 1, partial: 1 });
  });
  it("returns null for missing, nonfinite, future or reversed timestamps; malformed timestamp input is rejected", async () => {
    for (const complete of ["NULL", "'infinity'", "'-infinity'", "'2026-10-05Z'"]) {
      const result = await db.query<{ days: number | null }>(
        `SELECT private.review_elapsed_days(${complete}::timestamptz,'2026-10-03Z','2026-10-04Z') days`,
      );
      expect(result.rows[0].days).toBeNull();
    }
    expect(
      (
        await db.query<{ days: number | null }>(
          "SELECT private.review_elapsed_days('2026-10-01Z','2026-10-05Z','2026-10-04Z') days",
        )
      ).rows[0].days,
    ).toBeNull();
    await expect(
      db.exec("SELECT private.review_elapsed_days('not-a-date','2026-10-05Z','2026-10-04Z')"),
    ).rejects.toThrow();
  });
  it("projects only day counts, uses first followup writing, and does not change original ratings or timestamps", async () => {
    const id = await seed();
    await db.query(
      "UPDATE private.consultation_reviews SET created_at='2026-10-03T00:59:00Z' WHERE id=$1",
      [id],
    );
    const saved = (
      await rpc<{ revision: number }>(
        IDS.customerA,
        `public.save_review_followup('${id}','첫 후속 경험',0)`,
      )
    ).value;
    await db.query(
      "UPDATE private.review_extensions SET followup_created_at='2026-10-04T01:00:00Z',followup_updated_at='2026-10-05T01:00:00Z' WHERE review_id=$1",
      [id],
    );
    const before = await db.query("SELECT to_jsonb(b) row FROM public.bookings b ORDER BY id");
    const result = (
      await rpc<ReviewLibraryPage>(null, "public.list_review_library(NULL,'followup')")
    ).value;
    expect(result.items[0].consultationElapsed).toEqual({
      basis: "elapsed_24h",
      reviewDays: 1,
      followupDays: 3,
    });
    expect(result.items[0].rating).toBe(1);
    expect(new Date(result.items[0].createdAt).toISOString()).toBe("2026-10-03T00:59:00.000Z");
    const text = JSON.stringify(result);
    for (const privateValue of [
      booking,
      IDS.customerA,
      "2026-10-01T01:00",
      "completed_at",
      "completedAt",
    ])
      expect(text).not.toContain(privateValue);
    expect(await db.query("SELECT to_jsonb(b) row FROM public.bookings b ORDER BY id")).toEqual(
      before,
    );
    await rpc(
      IDS.customerA,
      `public.save_review_followup('${id}','수정한 후속 경험',${saved.revision})`,
    );
    const after = (
      await rpc<ReviewLibraryPage>(null, "public.list_review_library(NULL,'followup')")
    ).value;
    expect(after.items[0].consultationElapsed).toEqual(result.items[0].consultationElapsed);
    expect(after.total).toBe(1);
    expect(after.items[0].rating).toBe(1);
  });
  it("leaves missing completion unknown even when booking date and review dates exist", async () => {
    await seed(null);
    const result = (await rpc<ReviewLibraryPage>(null, "public.list_review_library()")).value;
    expect(result.items[0].consultationElapsed).toEqual({
      basis: "elapsed_24h",
      reviewDays: null,
      followupDays: null,
    });
  });
  it("retains public hide, delete, inactive counselor rules and denies direct private helper reads", async () => {
    const id = await seed();
    await rpc(IDS.customerA, `public.save_review_followup('${id}','후속 경험',0)`);
    const list = async () =>
      (await rpc<ReviewLibraryPage>(null, "public.list_review_library(NULL,'followup')")).value;
    expect((await list()).total).toBe(1);
    await rpc(IDS.admin, `public.moderate_consultation_review('${id}',true,'합성 검토 사유')`);
    expect((await list()).total).toBe(0);
    await rpc(IDS.admin, `public.moderate_consultation_review('${id}',false,'합성 복원 사유')`);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    expect((await list()).total).toBe(0);
    await db.query("UPDATE public.tarotists SET is_active=true WHERE id=$1", [IDS.tarotistId]);
    await rpc(IDS.customerA, `public.delete_booking_review('${booking}')`);
    expect((await list()).total).toBe(0);
    for (const actor of [null, IDS.customerB, IDS.admin])
      await expect(
        asUser(db, actor, "SELECT private.review_elapsed_days(now(),now(),now())"),
      ).rejects.toThrow(/permission denied/);
  });
});
