// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { type PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, seedBooking } from "./booking-db";
let db: PGlite | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});

// This executes real PostgreSQL (WASM), RLS, triggers and RPC bodies. It does not
// claim a Supabase integration or multi-connection race proof.
describe("booking PostgreSQL integrity", () => {
  it("reproduces the historical pending-dedupe cancellation suppression", async () => {
    db = await createBookingDb({ hardened: false });
    await seedBooking(db, {
      reschedule_status: "pending",
      pending_reschedule_date: "2099-01-06",
      pending_reschedule_time: "10:00",
    });
    const result = await db.query(
      `UPDATE bookings SET status='cancelled' WHERE id='${IDS.booking}' RETURNING status`,
    );
    expect(result.rows).toEqual([]);
    expect((await db.query(`SELECT status FROM bookings WHERE id='${IDS.booking}'`)).rows).toEqual([
      { status: "pending_payment" },
    ]);
  }, 60_000);
  it("T14 cancels pending changes, persists refund metadata and preserves paid fact", async () => {
    db = await createBookingDb();
    await seedBooking(db, {
      paid_at: "2026-01-01T00:00:00Z",
      status: "confirmed",
      reschedule_status: "pending",
      pending_reschedule_date: "2099-01-06",
      pending_reschedule_time: "10:00",
    });
    const result = await asUser(
      db,
      IDS.customerA,
      `SELECT * FROM cancel_booking('${IDS.booking}')`,
    );
    expect(result.rows[0]).toMatchObject({
      status: "cancelled",
      refund_amount: 60000,
      refund_policy_applied: "full",
      already_cancelled: false,
    });
    const saved = (
      await db.query(
        `SELECT status,paid_at,price,refunded_at,reschedule_status FROM bookings WHERE id='${IDS.booking}'`,
      )
    ).rows[0];
    expect(saved).toMatchObject({
      status: "cancelled",
      price: 60000,
      refunded_at: null,
      reschedule_status: null,
    });
    expect((saved as Record<string, unknown>).paid_at).toBeTruthy();
    expect(
      (await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${IDS.booking}')`)).rows[0],
    ).toMatchObject({ already_cancelled: true, refund_amount: 60000 });
  }, 60_000);
  it("T02/T03/T04 enforces seven-role booking reads, privileged writes and role assignment", async () => {
    db = await createBookingDb();
    await seedBooking(db);
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.admin]) {
      expect(
        (await asUser(db, actor, `SELECT id FROM bookings WHERE id='${IDS.booking}'`)).rows,
      ).toHaveLength(1);
    }
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.ops]) {
      expect(
        (await asUser(db, actor, `SELECT id FROM bookings WHERE id='${IDS.booking}'`)).rows,
      ).toHaveLength(0);
      await expect(
        asUser(db, actor, `SELECT * FROM report_booking_deposit('${IDS.booking}','합성',NULL)`),
      ).rejects.toThrow(/본인 예약/);
      await expect(
        asUser(db, actor, `SELECT * FROM cancel_booking('${IDS.booking}')`),
      ).rejects.toThrow(/본인 예약/);
      expect(
        (
          await asUser(
            db,
            actor,
            `UPDATE bookings SET status='cancelled' WHERE id='${IDS.booking}' RETURNING id`,
          )
        ).rows,
      ).toHaveLength(0);
    }
    await expect(asUser(db, null, "SELECT * FROM bookings")).rejects.toThrow(/permission denied/);
    for (const patch of [
      "paid_at=now()",
      "status='confirmed'",
      "refund_amount=60000",
      "user_id='" + IDS.customerB + "'",
      "price=1",
      "reschedule_status='approved'",
    ]) {
      await expect(
        asUser(db, IDS.customerA, `UPDATE bookings SET ${patch} WHERE id='${IDS.booking}'`),
      ).rejects.toThrow(/Protected|owner|administrator/);
    }
    expect(
      (
        await asUser(
          db,
          IDS.customerA,
          `DELETE FROM bookings WHERE id='${IDS.booking}' RETURNING id`,
        )
      ).rows,
    ).toHaveLength(0);
    await expect(
      asUser(db, IDS.ops, `INSERT INTO user_roles(user_id,role) VALUES ('${IDS.ops}','admin')`),
    ).rejects.toThrow(/row-level security/);
  }, 60_000);
  it("T10/T11/T17 deposit is idempotent, cancellation keeps payment and cancelled rows cannot be paid", async () => {
    db = await createBookingDb();
    await seedBooking(db);
    const first = (
      await asUser(
        db,
        IDS.customerA,
        `SELECT * FROM report_booking_deposit('${IDS.booking}','합성 A',NULL)`,
      )
    ).rows[0] as Record<string, unknown>;
    const second = (
      await asUser(
        db,
        IDS.customerA,
        `SELECT * FROM report_booking_deposit('${IDS.booking}','다른 이름',NULL)`,
      )
    ).rows[0] as Record<string, unknown>;
    expect(first).toMatchObject({
      status: "confirmed",
      payment_status: "paid",
      already_reported: false,
    });
    expect(second).toMatchObject({
      paid_at: first.paid_at,
      depositor_name: "합성 A",
      already_reported: true,
    });
    await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${IDS.booking}')`);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `SELECT * FROM report_booking_deposit('${IDS.booking}','합성 A',NULL)`,
      ),
    ).rejects.toThrow(/취소된 예약/);
    expect(
      (await db.query(`SELECT status,payment_status,paid_at,refund_amount FROM bookings`)).rows[0],
    ).toMatchObject({
      status: "cancelled",
      payment_status: "paid",
      paid_at: first.paid_at,
      refund_amount: 60000,
    });
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM notifications WHERE booking_id='${IDS.booking}' AND type='booking_status'`,
        )
      ).rows[0],
    ).toEqual({ n: 1 });
  }, 60_000);
  it("T08/T09/T13 blocks overlap, closed/inactive/past slots and rechecks approval", async () => {
    db = await createBookingDb();
    await seedBooking(db, { duration_min: 60, price: 120000 });
    await expect(
      seedBooking(db, { id: "30000000-0000-4000-8000-000000000002", booking_time: "10:30" }),
    ).rejects.toThrow(/no longer available|exclusion/);
    // The exclusion constraint must protect the interval independently of the
    // friendly trigger check (the constraint also arbitrates concurrent writes).
    await db.exec("ALTER TABLE bookings DISABLE TRIGGER enforce_booking_slot_trg");
    await expect(
      seedBooking(db, { id: "30000000-0000-4000-8000-000000000002", booking_time: "10:30" }),
    ).rejects.toMatchObject({ code: "23P01" });
    await db.exec("ALTER TABLE bookings ENABLE TRIGGER enforce_booking_slot_trg");
    await expect(
      seedBooking(db, { id: "30000000-0000-4000-8000-000000000002", booking_time: "18:00" }),
    ).rejects.toThrow(/outside active/);
    await expect(
      seedBooking(db, { id: "30000000-0000-4000-8000-000000000002", booking_date: "2020-01-01" }),
    ).rejects.toThrow(/past/);
    await db.exec(
      `UPDATE tarotist_availability SET is_active=false WHERE tarotist_id='${IDS.otherTarotistId}'`,
    );
    await expect(
      seedBooking(db, {
        id: "30000000-0000-4000-8000-000000000002",
        tarotist_id: IDS.otherTarotistId,
      }),
    ).rejects.toThrow(/outside active/);
    await asUser(
      db,
      IDS.customerA,
      `UPDATE bookings SET reschedule_status='pending',pending_reschedule_date='2099-01-06',pending_reschedule_time='10:00' WHERE id='${IDS.booking}'`,
    );
    await seedBooking(db, {
      id: "30000000-0000-4000-8000-000000000002",
      booking_date: "2099-01-06",
      booking_time: "10:30",
    });
    await expect(
      asUser(db, IDS.admin, `SELECT * FROM decide_booking_reschedule('${IDS.booking}',true)`),
    ).rejects.toThrow(/no longer available|exclusion/);
    expect(
      (
        await db.query(
          `SELECT booking_date::text,reschedule_status FROM bookings WHERE id='${IDS.booking}'`,
        )
      ).rows[0],
    ).toMatchObject({ booking_date: "2099-01-05", reschedule_status: "pending" });
  }, 60_000);
  it("T12 preserves the two-person paid total across duplicate requests, approval and withdrawal", async () => {
    db = await createBookingDb();
    await seedBooking(db, { paid_at: "2026-01-01T00:00:00Z", status: "confirmed" });
    const request = `UPDATE bookings SET reschedule_status='pending',pending_reschedule_date='2099-01-06',pending_reschedule_time='10:00' WHERE id='${IDS.booking}' RETURNING reschedule_requested_at`;
    const first = (await asUser(db, IDS.customerA, request)).rows[0];
    expect((await asUser(db, IDS.customerA, request)).rows[0]).toEqual(first);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `UPDATE bookings SET booking_time='11:00' WHERE id='${IDS.booking}'`,
      ),
    ).rejects.toThrow(/Protected/);
    await expect(
      asUser(db, IDS.ops, `SELECT * FROM decide_booking_reschedule('${IDS.booking}',true)`),
    ).rejects.toThrow(/관리자/);
    const approved = (
      await asUser(
        db,
        IDS.admin,
        `SELECT price,paid_at,reschedule_status FROM decide_booking_reschedule('${IDS.booking}',true)`,
      )
    ).rows[0] as Record<string, unknown>;
    expect(approved).toMatchObject({ price: 60000, reschedule_status: "approved" });
    expect(approved.paid_at).toBeTruthy();
    await asUser(
      db,
      IDS.customerA,
      `UPDATE bookings SET reschedule_status='pending',pending_reschedule_date='2099-01-07',pending_reschedule_time='10:00' WHERE id='${IDS.booking}'`,
    );
    await asUser(
      db,
      IDS.customerA,
      `UPDATE bookings SET reschedule_status=NULL,pending_reschedule_date=NULL,pending_reschedule_time=NULL,reschedule_requested_at=NULL WHERE id='${IDS.booking}'`,
    );
    await expect(
      asUser(db, IDS.admin, `SELECT * FROM decide_booking_reschedule('${IDS.booking}',true)`),
    ).rejects.toThrow(/대기 중/);
    await asUser(db, IDS.customerA, request);
    const rejected = (
      await asUser(
        db,
        IDS.admin,
        `SELECT price,paid_at,reschedule_status FROM decide_booking_reschedule('${IDS.booking}',false)`,
      )
    ).rows[0];
    expect(rejected).toMatchObject({
      price: 60000,
      paid_at: approved.paid_at,
      reschedule_status: "rejected",
    });
  }, 60_000);

  it("returns occupied starts for the full requested duration and denies forged paid inserts", async () => {
    db = await createBookingDb();
    await seedBooking(db, { booking_time: "10:30" });
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT booking_time FROM get_occupied_booking_starts('${IDS.tarotistId}','2099-01-05',30) WHERE booking_time='10:00'`,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT booking_time FROM get_occupied_booking_starts('${IDS.tarotistId}','2099-01-05',60) WHERE booking_time='10:00'`,
        )
      ).rows,
    ).toHaveLength(1);
    await expect(
      asUser(
        db,
        null,
        `SELECT * FROM get_occupied_booking_starts('${IDS.tarotistId}','2099-01-05',NULL)`,
      ),
    ).rejects.toThrow(/Invalid duration/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `INSERT INTO bookings(user_id,tarotist_id,booking_date,booking_time,price,paid_at,status) VALUES('${IDS.customerA}','${IDS.tarotistId}','2099-01-05','12:00',1,now(),'confirmed')`,
      ),
    ).rejects.toThrow(/Protected/);
  }, 60_000);
  it("reconciles a historical paid-but-pending row without replacing the original payment timestamp", async () => {
    db = await createBookingDb();
    await seedBooking(db, {
      paid_at: "2026-01-01T00:00:00Z",
      payment_status: "paid",
      status: "pending_payment",
    });
    const row = (
      await asUser(
        db,
        IDS.customerA,
        `SELECT * FROM report_booking_deposit('${IDS.booking}','합성 A',NULL)`,
      )
    ).rows[0];
    expect(row).toMatchObject({
      status: "confirmed",
      payment_status: "paid",
      already_reported: true,
    });
    expect(
      (
        await db.query(
          `SELECT paid_at = '2026-01-01T00:00:00Z'::timestamptz AS preserved FROM bookings WHERE id='${IDS.booking}'`,
        )
      ).rows[0],
    ).toEqual({ preserved: true });
  }, 60_000);
});
