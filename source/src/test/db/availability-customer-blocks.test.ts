// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
let db: PGlite | undefined;
const exceptionId = "40000000-0000-4000-8000-000000000001";
const secondId = "40000000-0000-4000-8000-000000000002";
const bookingId = "30000000-0000-4000-8000-000000000002";
async function setup() {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  return db;
}
const save = (
  id = exceptionId,
  date = "2099-01-05",
  kind = "closed",
  start = "NULL",
  end = "NULL",
  revision = "NULL",
) =>
  `SELECT save_tarotist_schedule_exception('${id}','${IDS.tarotistId}','${date}','${kind}',${start},${end},30,'합성 휴무 사유',${revision}) result`;
const block = (active = true, revision = "NULL", customer = IDS.customerA) =>
  `SELECT set_tarotist_customer_block('${IDS.tarotistId}','${customer}',${active},'safety','합성 안전 사유',${revision}) result`;
afterEach(async () => {
  await db?.close();
  db = undefined;
});

describe("date schedules and counselor-specific customer blocks: PostgreSQL subset", () => {
  it("whole closure wins, private reasons stay private, and existing reservations are preserved", async () => {
    const db = await setup();
    await seedBooking(db);
    const row = (await asUser(db, IDS.tarotist, save())).rows[0] as {
      result: { conflicts: unknown[] };
    };
    expect(row.result.conflicts).toHaveLength(1);
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT * FROM get_available_booking_slots('${IDS.tarotistId}','2099-01-05',30)`,
        )
      ).rows,
    ).toEqual([]);
    expect(
      (await db.query(`SELECT status,payment_status FROM bookings WHERE id='${IDS.booking}'`))
        .rows[0],
    ).toEqual({ status: "pending_payment", payment_status: "unpaid" });
    await expect(seedBooking(db, { id: bookingId, booking_time: "12:00" })).rejects.toThrow(
      /outside active/,
    );
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT * FROM get_tarotist_date_availability('${IDS.tarotistId}','2099-01-05')`,
        )
      ).rows[0],
    ).toEqual({ kind: "closed", start_time: null, end_time: null, slot_duration_min: 30 });
    expect(
      (await asUser(db, IDS.customerA, "SELECT * FROM tarotist_schedule_exceptions")).rows,
    ).toEqual([]);
    // Closure does not retroactively invalidate an already accepted reservation's payment/cancellation.
    expect(
      (
        await asUser(
          db,
          IDS.customerA,
          `SELECT * FROM report_booking_deposit('${IDS.booking}','합성',NULL)`,
        )
      ).rows[0],
    ).toMatchObject({ status: "confirmed" });
    await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${IDS.booking}')`);
  }, 60_000);
  it("date replacement and half-open partial blocks allow only the complete consultation interval", async () => {
    const db = await setup();
    await asUser(
      db,
      IDS.tarotist,
      save(exceptionId, "2099-01-05", "override", "'18:00'", "'21:00'"),
    );
    await asUser(db, IDS.tarotist, save(secondId, "2099-01-05", "blocked", "'19:00'", "'20:00'"));
    const slots = (
      await asUser(
        db,
        null,
        `SELECT time::text FROM get_available_booking_slots('${IDS.tarotistId}','2099-01-05',60)`,
      )
    ).rows;
    expect(slots).toEqual([{ time: "18:00:00" }, { time: "20:00:00" }]);
    await expect(seedBooking(db, { booking_time: "18:30", duration_min: 60 })).rejects.toThrow(
      /outside active/,
    );
    await seedBooking(db, { booking_time: "18:00", duration_min: 60 });
    await expect(seedBooking(db, { id: bookingId, booking_time: "09:00" })).rejects.toThrow(
      /outside active/,
    );
    await asUser(db, IDS.tarotist, save("40000000-0000-4000-8000-000000000003"));
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT * FROM get_available_booking_slots('${IDS.tarotistId}','2099-01-05',30)`,
        )
      ).rows,
    ).toEqual([]);
  }, 60_000);
  it("guards create/edit/remove roles, idempotence, revision conflicts, and audit immutability", async () => {
    const db = await setup();
    for (const actor of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.ops])
      await expect(asUser(db, actor, save())).rejects.toThrow(/권한/);
    await expect(asUser(db, null, save())).rejects.toThrow(/permission denied/);
    await asUser(db, IDS.tarotist, save());
    await asUser(db, IDS.tarotist, save());
    expect((await db.query("SELECT count(*)::int n FROM tarotist_schedule_audit")).rows[0]).toEqual(
      { n: 1 },
    );
    await expect(asUser(db, IDS.tarotist, save(exceptionId, "2099-01-06"))).rejects.toThrow(
      /변경됐/,
    );
    await asUser(db, IDS.admin, save(exceptionId, "2099-01-06", "closed", "NULL", "NULL", "1"));
    await asUser(
      db,
      IDS.admin,
      `SELECT remove_tarotist_schedule_exception('${exceptionId}','일정 해제',2)`,
    );
    await asUser(
      db,
      IDS.admin,
      `SELECT remove_tarotist_schedule_exception('${exceptionId}','반복 해제',2)`,
    );
    expect((await db.query("SELECT count(*)::int n FROM tarotist_schedule_audit")).rows[0]).toEqual(
      { n: 3 },
    );
    await expect(asUser(db, IDS.tarotist, "DELETE FROM tarotist_schedule_audit")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, IDS.tarotist, "UPDATE tarotist_schedule_exceptions SET is_active=true"),
    ).rejects.toThrow(/permission denied/);
  }, 60_000);
  it("rechecks date rules for a pending change and for later approval", async () => {
    const db = await setup();
    await seedBooking(db);
    await asUser(
      db,
      IDS.customerA,
      `UPDATE bookings SET reschedule_status='pending',pending_reschedule_date='2099-01-06',pending_reschedule_time='10:00' WHERE id='${IDS.booking}'`,
    );
    await asUser(db, IDS.tarotist, save(exceptionId, "2099-01-06"));
    await expect(
      asUser(db, IDS.admin, `SELECT * FROM decide_booking_reschedule('${IDS.booking}',true)`),
    ).rejects.toThrow(/outside active/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `UPDATE bookings SET pending_reschedule_time='11:00' WHERE id='${IDS.booking}'`,
      ),
    ).rejects.toThrow(/outside active/);
    expect(
      (
        await db.query(
          `SELECT booking_date::text,reschedule_status FROM bookings WHERE id='${IDS.booking}'`,
        )
      ).rows[0],
    ).toEqual({ booking_date: "2099-01-05", reschedule_status: "pending" });
  }, 60_000);
  it("blocks only new bookings to that counselor and keeps existing payment/change/cancel rights", async () => {
    const db = await setup();
    await seedBooking(db);
    await asUser(db, IDS.tarotist, block());
    await asUser(db, IDS.tarotist, block());
    expect(
      (await db.query("SELECT count(*)::int n FROM tarotist_customer_block_audit")).rows[0],
    ).toEqual({ n: 1 });
    await expect(
      asUser(
        db,
        IDS.customerA,
        `INSERT INTO bookings(user_id,tarotist_id,booking_date,booking_time,price) VALUES('${IDS.customerA}','${IDS.tarotistId}','2099-01-05','12:00',30000)`,
      ),
    ).rejects.toThrow(/신규 예약/);
    await seedBooking(db, { id: bookingId, tarotist_id: IDS.otherTarotistId });
    await asUser(
      db,
      IDS.customerA,
      `SELECT * FROM report_booking_deposit('${IDS.booking}','합성',NULL)`,
    );
    await asUser(
      db,
      IDS.customerA,
      `UPDATE bookings SET reschedule_status='pending',pending_reschedule_date='2099-01-06',pending_reschedule_time='10:00' WHERE id='${IDS.booking}'`,
    );
    await asUser(db, IDS.admin, `SELECT * FROM decide_booking_reschedule('${IDS.booking}',true)`);
    await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${IDS.booking}')`);
    expect(
      (await db.query(`SELECT status,paid_at FROM bookings WHERE id='${IDS.booking}'`)).rows[0],
    ).toMatchObject({ status: "cancelled" });
  }, 60_000);
  it("requires a real relationship, denies seven-role leaks and lets admin unblock without creating blocks", async () => {
    const db = await setup();
    await seedBooking(db);
    await expect(asUser(db, IDS.tarotist, block(true, "NULL", IDS.customerB))).rejects.toThrow(
      /실제 예약 관계/,
    );
    for (const actor of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.ops, IDS.admin])
      await expect(asUser(db, actor, block())).rejects.toThrow(/본인 상담 고객/);
    await expect(asUser(db, null, block())).rejects.toThrow(/permission denied/);
    await asUser(db, IDS.tarotist, block());
    for (const actor of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.ops]) {
      expect((await asUser(db, actor, "SELECT * FROM tarotist_customer_blocks")).rows).toEqual([]);
      expect((await asUser(db, actor, "SELECT * FROM tarotist_customer_block_audit")).rows).toEqual(
        [],
      );
      await expect(
        asUser(db, actor, `SELECT list_tarotist_customer_blocks('${IDS.tarotistId}')`),
      ).rejects.toThrow(/권한/);
    }
    const relationships = (
      await asUser(
        db,
        IDS.tarotist,
        `SELECT * FROM list_tarotist_customer_relationships('${IDS.tarotistId}')`,
      )
    ).rows;
    expect(relationships[0]).toMatchObject({
      customer_id: IDS.customerA,
      display_label: "고객 · 000001",
    });
    expect(Object.keys(relationships[0] as object)).not.toContain("email");
    await asUser(db, IDS.admin, block(false, "1"));
    await asUser(db, IDS.admin, block(false, "1"));
    expect(
      (await db.query("SELECT count(*)::int n FROM tarotist_customer_block_audit")).rows[0],
    ).toEqual({ n: 2 });
    await seedBooking(db, { id: bookingId, booking_time: "12:00" });
    await expect(
      asUser(db, IDS.tarotist, "DELETE FROM tarotist_customer_block_audit"),
    ).rejects.toThrow(/permission denied/);
  }, 60_000);
  it("inactive counselor, KST past boundary and occupied full intervals remain enforced", async () => {
    const db = await setup();
    await seedBooking(db, { booking_time: "10:30" });
    const rows = (
      await asUser(
        db,
        null,
        `SELECT time::text,available,booked FROM get_available_booking_slots('${IDS.tarotistId}','2099-01-05',60) WHERE time='10:00'`,
      )
    ).rows;
    expect(rows).toEqual([{ time: "10:00:00", available: false, booked: true }]);
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT bool_and(past) past FROM get_available_booking_slots('${IDS.tarotistId}','2000-01-01',30)`,
        )
      ).rows[0],
    ).toEqual({ past: true });
    await db.exec(`UPDATE tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    expect(
      (
        await asUser(
          db,
          null,
          `SELECT * FROM get_available_booking_slots('${IDS.tarotistId}','2099-01-05',30)`,
        )
      ).rows,
    ).toEqual([]);
  }, 60_000);
});
