// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, seedBooking, IDS, asUser, migrationSql } from "./booking-db";
let db: PGlite;
const rid = "60000000-0000-4000-8000-000000000001";
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await db.exec(migrationSql("20261026050000_booking_policy_requests.sql"));
}, 60_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(
    "DELETE FROM private.booking_policy_audit;DELETE FROM booking_adjustment_requests;DELETE FROM bookings; UPDATE private.booking_override_policy SET enabled=false,allowed_reasons='{}',policy_version='unapproved'; DELETE FROM role_permissions WHERE permission='booking.cancel.override'",
  );
  await seedBooking(db, { status: "confirmed", paid_at: "2026-01-01T00:00:00Z" });
});
const request = `SELECT request_booking_adjustment('${IDS.booking}','${rid}',60,2,'시간 변경 검토 요청') AS result`;
const cancel = `SELECT override_cancel_booking('${IDS.booking}','${rid}',60000,'test_reason','합성 테스트 예외 취소 사유',true) AS result`;
it("server quotes a separate adjustment and keeps original paid facts across duplicate retries", async () => {
  const first = (await asUser(db, IDS.customerA, request)).rows[0];
  expect(first).toMatchObject({
    result: { old_amount: 60000, quoted_amount: 120000, state: "requested" },
  });
  expect((await asUser(db, IDS.customerA, request)).rows[0]).toEqual(first);
  expect((await db.query("SELECT price,paid_at FROM bookings")).rows[0]).toMatchObject({
    price: 60000,
  });
  expect((await db.query("SELECT paid_at IS NOT NULL AS paid FROM bookings")).rows[0]).toEqual({
    paid: true,
  });
  await expect(
    asUser(db, IDS.customerA, request.replace(rid, rid.replace(/1$/, "2"))),
  ).rejects.toThrow(/already_pending/);
  await expect(asUser(db, IDS.customerA, request.replace("60,2", "30,2"))).rejects.toThrow(
    /idempotency_conflict/,
  );
});
it("rejects foreign requests, direct writes and non-admin review", async () => {
  await expect(asUser(db, IDS.customerB, request)).rejects.toThrow(/booking_not_owned/);
  await asUser(db, IDS.customerA, request);
  await expect(
    asUser(db, IDS.ops, `SELECT review_booking_adjustment('${rid}','reviewed','검토 기록')`),
  ).rejects.toThrow(/admin_required/);
  const result = await asUser(
    db,
    IDS.admin,
    `SELECT review_booking_adjustment('${rid}','reviewed','실제 송금 미실행 검토') AS result`,
  );
  expect(result.rows[0]).toMatchObject({ result: { state: "reviewed", reviewer_id: IDS.admin } });
  await expect(
    asUser(db, IDS.customerA, "UPDATE booking_adjustment_requests SET quoted_amount=1"),
  ).rejects.toThrow(/permission denied/);
  expect(
    (await asUser(db, IDS.customerB, "SELECT get_booking_policy_requests() AS result")).rows[0],
  ).toMatchObject({ result: { requests: [] } });
});
it("override remains disabled until separate permission and approved policy exist", async () => {
  for (const actor of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops, IDS.admin])
    await expect(asUser(db, actor, cancel)).rejects.toThrow(/override_permission/);
  await db.exec("INSERT INTO role_permissions VALUES('admin','booking.cancel.override')");
  await expect(asUser(db, IDS.admin, cancel)).rejects.toThrow(/override_policy_not_approved/);
});
it("approved synthetic override requires acknowledgement, preserves money facts and is idempotent", async () => {
  await db.exec(
    "INSERT INTO role_permissions VALUES('admin','booking.cancel.override');UPDATE private.booking_override_policy SET enabled=true,allowed_reasons=ARRAY['test_reason'],policy_version='synthetic-test-only'",
  );
  await expect(asUser(db, IDS.admin, cancel.replace(",true)", ",false)"))).rejects.toThrow(
    /acknowledgement/,
  );
  await expect(asUser(db, IDS.admin, cancel.replace(",60000,", ",1,"))).rejects.toThrow(
    /amount_changed/,
  );
  const first = (await asUser(db, IDS.admin, cancel)).rows[0];
  expect(first).toMatchObject({
    result: { status: "cancelled", refundState: "review_required", moneyMoved: false },
  });
  expect((await asUser(db, IDS.admin, cancel)).rows[0]).toEqual(first);
  expect(
    (await db.query("SELECT count(*)::int AS n FROM private.booking_policy_audit")).rows[0],
  ).toEqual({ n: 1 });
  expect(
    (await db.query("SELECT price,refunded_at,paid_at IS NOT NULL AS paid FROM bookings")).rows[0],
  ).toEqual({ price: 60000, refunded_at: null, paid: true });
});
