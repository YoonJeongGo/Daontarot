// @vitest-environment node
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";

const { customerA, customerB, tarotist, tarotistId, unrelatedTarotist } = IDS;
const date = "2099-01-05";
const trial = "40000000-0000-4000-8000-000000000001";
const nextTrial = "40000000-0000-4000-8000-000000000002";
const nextRegular = "30000000-0000-4000-8000-000000000002";
const unit = 1370; // Synthetic price supplied explicitly by this test's counselor.
let db: PGlite;
async function run(actor: string | null, sql: string) {
  const result = await asUser(db, actor, sql);
  return { rows: result.rows as Record<string, unknown>[] };
}
const manage = (price = unit, published = true, revision = 0, actor = tarotist) =>
  run(
    actor,
    `SELECT manage_chat_trial_offer('${actor}','${tarotistId}',${price},${published},${revision}) offer`,
  );
const book = (time = "11:00", id = trial, actor = customerA, quote = unit * 2, party = 2) =>
  run(
    actor,
    `SELECT book_chat_trial('${actor}','${tarotistId}','${id}','${date}','${time}',${party},${quote}) id`,
  );
const change = (time: string | null, revision = 1, actor = customerA) =>
  run(
    actor,
    `SELECT change_chat_trial('${actor}','${trial}',${revision},'${date}',${time === null ? "NULL" : `'${time}'`},${time === null}) id`,
  );
const list = async (actor: string, counselor: string | null = null) =>
  (
    await run(
      actor,
      `SELECT list_chat_trials('${actor}',${counselor ? `'${counselor}'` : "NULL"}) history`,
    )
  ).rows[0].history;
beforeEach(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  const vacation = migrationSql("20261029070000_reference_counselor_subscriptions.sql");
  await db.exec(
    vacation.slice(
      vacation.indexOf("CREATE TABLE private.counselor_alert_events"),
      vacation.indexOf("CREATE INDEX counselor_alert_due"),
    ),
  );
  await seedBooking(db);
  await db.exec(migrationSql("20261201050000_chat_trial_appointments.sql"));
}, 60_000);
afterEach(async () => {
  await db?.close();
});
describe("15-minute chat trial appointments on the existing reservation calendar", () => {
  it("executes the repository SQL181 grant checks for anonymous, authenticated and service roles", async () => {
    const sql = readFileSync("scripts/verify-admin-rpc-permissions.sql", "utf8").match(
      /^-- SQL181:[\s\S]*?(?=^-- SQL\d+\b|^ROLLBACK;)/m,
    )?.[0];
    if (!sql) throw new Error("Missing SQL181 checks");
    await db.exec(sql);
  });
  it("requires an active counselor owner to publish an explicit trial price and rejects a stale quote or counterfeit actor", async () => {
    expect(
      (await run(tarotist, `SELECT manage_chat_trial_offer('${tarotist}','${tarotistId}') offer`))
        .rows[0].offer,
    ).toEqual({ price: null, published: false, revision: 0 });
    await expect(book()).rejects.toThrow(/접수하지/);
    expect(
      (await run(null, `SELECT * FROM get_available_booking_slots('${tarotistId}','${date}',15)`))
        .rows,
    ).toHaveLength(0);
    await expect(manage(unit, true, 0, customerB)).rejects.toThrow(/권한/);
    await expect(manage(0)).rejects.toThrow(/금액/);
    expect((await manage()).rows[0].offer).toEqual({ price: unit, published: true, revision: 1 });
    expect(
      (
        await run(
          null,
          `SELECT chat_trial_price(t) price FROM tarotists t WHERE id='${tarotistId}'`,
        )
      ).rows[0].price,
    ).toBe(unit);
    await expect(manage(unit + 1, true, 0)).rejects.toThrow(/버전/);
    await expect(book("11:00", trial, customerA, 1)).rejects.toThrow(/금액/);
    await expect(book("11:00", trial, customerA, unit * 7, 7)).rejects.toThrow(/인원/);
    await expect(
      run(
        customerB,
        `SELECT book_chat_trial('${customerA}','${tarotistId}','${trial}','${date}','11:00',2,${2 * unit})`,
      ),
    ).rejects.toThrow(/로그인/);
    await expect(
      run(
        null,
        `SELECT book_chat_trial(NULL,'${tarotistId}','${trial}','${date}','11:00',2,${2 * unit})`,
      ),
    ).rejects.toThrow(/permission/);
    await db.exec(`UPDATE tarotists SET is_active=false WHERE id='${tarotistId}'`);
    await expect(book()).rejects.toThrow(/접수하지/);
    await expect(manage(unit, true, 1)).rejects.toThrow(/활동 중/);
  });
  it("persists the quoted party and amount, replays one request, scopes both histories and does not create a charge", async () => {
    await manage();
    await book();
    await book();
    expect(await list(customerA)).toMatchObject([
      {
        id: trial,
        party: 2,
        total: 2740,
        date,
        time: "11:00",
        revision: 1,
        active: true,
        canReschedule: true,
      },
    ]);
    expect(await list(tarotist, tarotistId)).toMatchObject([{ id: trial, canReschedule: false }]);
    expect(await list(customerB)).toEqual([]);
    await expect(list(unrelatedTarotist, tarotistId)).rejects.toThrow(/권한/);
    await expect(book("12:00")).rejects.toThrow(/접수 번호/);
    await expect(book("11:00", trial, customerB)).rejects.toThrow(/접수 번호/);
    await expect(run(customerA, "SELECT * FROM private.chat_trial_calendar")).rejects.toThrow(
      /permission/,
    );
    expect(
      (await db.query<{ n: number }>("SELECT count(*)::integer n FROM public.bookings")).rows[0].n,
    ).toBe(1);
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::integer n FROM private.chat_trial_calendar WHERE is_trial",
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("blocks overlapping trial and ordinary bookings in both directions including backfill, move and duration changes", async () => {
    await db.exec(
      `UPDATE tarotist_availability SET slot_duration_min=15 WHERE tarotist_id='${tarotistId}'`,
    );
    await manage();
    await expect(book("10:15")).rejects.toThrow(/이미 예약/);
    await book("10:30");
    for (const duration of [15, 30]) {
      const result = await run(
        null,
        `SELECT time::text,booked FROM get_available_booking_slots('${tarotistId}','${date}',${duration}) WHERE time IN ('10:30','10:45')`,
      );
      expect(result.rows).toEqual([
        { time: "10:30:00", booked: true },
        { time: "10:45:00", booked: false },
      ]);
    }
    expect(
      (
        await db.query(
          `SELECT booking_time::text FROM private.get_booked_slots('${tarotistId}','${date}','10:30','10:45') ORDER BY 1`,
        )
      ).rows,
    ).toHaveLength(15);
    await expect(seedBooking(db, { id: nextRegular, booking_time: "10:30" })).rejects.toThrow(
      /exclusion constraint/,
    );
    await seedBooking(db, { id: nextRegular, booking_time: "10:45" });
    await expect(change("11:00")).rejects.toThrow(/이미 예약/);
    await expect(
      db.exec(`UPDATE bookings SET duration_min=60 WHERE id='${IDS.booking}'`),
    ).rejects.toThrow(/exclusion constraint|no longer available/);
    await expect(
      db.exec(`UPDATE bookings SET booking_time='10:30' WHERE id='${nextRegular}'`),
    ).rejects.toThrow(/exclusion constraint/);
    await expect(
      db.exec(
        `UPDATE bookings SET pending_reschedule_date='${date}',pending_reschedule_time='10:30',reschedule_status='pending' WHERE id='${nextRegular}'`,
      ),
    ).rejects.toThrow(/이미 예약/);
    await change("12:00");
    await db.exec(`UPDATE bookings SET booking_time='10:30' WHERE id='${nextRegular}'`);
    await expect(book("10:45", nextTrial)).rejects.toThrow(/이미 예약/);
  });
  it("preserves booked amounts on moves and allows cancellation after unpublish only to the member or owning counselor", async () => {
    await manage();
    await book();
    await manage(unit + 500, true, 1);
    await expect(change("12:00", 1, customerB)).rejects.toThrow(/권한/);
    await expect(change("12:00", 1, tarotist)).rejects.toThrow(/권한/);
    await change("12:00");
    expect(await list(customerA)).toMatchObject([{ total: unit * 2, time: "12:00", revision: 2 }]);
    await expect(change("13:00", 1)).rejects.toThrow(/상태/);
    await manage(unit + 500, false, 2);
    expect(await list(customerA)).toMatchObject([{ canReschedule: false }]);
    await expect(change("13:00", 2)).rejects.toThrow(/접수하지/);
    await expect(book("13:00", nextTrial)).rejects.toThrow(/접수하지/);
    await expect(change(null, 2, unrelatedTarotist)).rejects.toThrow(/권한/);
    await change(null, 2, tarotist);
    await change(null, 2, tarotist);
    expect(await list(customerA)).toMatchObject([{ active: false, revision: 3 }]);
    await seedBooking(db, { id: nextRegular, booking_time: "12:00" });
  });
  it("honors the counselor’s grid, holidays, vacation and member blocks, including on reschedule", async () => {
    await manage();
    await book("11:00");
    await expect(book("12:15", nextTrial)).rejects.toThrow(/선택한 시간/);
    await run(
      tarotist,
      `SELECT save_tarotist_schedule_exception('${nextTrial}','${tarotistId}','${date}','blocked','13:00','14:00',30,'합성 휴식',NULL)`,
    );
    await expect(change("13:30")).rejects.toThrow(/선택한 시간/);
    await db.exec(
      `INSERT INTO private.counselor_alert_events(counselor_id,kind,title,starts_at,ends_at,published,created_by) VALUES ('${tarotistId}','return','합성 휴가','${date} 14:00+09','${date} 15:00+09',true,'${tarotist}')`,
    );
    await expect(book("14:00", nextTrial)).rejects.toThrow(/선택한 시간/);
    await run(
      tarotist,
      `SELECT set_tarotist_customer_block('${tarotistId}','${customerA}',true,'safety','합성 차단',NULL)`,
    );
    expect(await list(customerA)).toMatchObject([{ canReschedule: false }]);
    await expect(change("15:00")).rejects.toThrow(/이 상담사에게/);
    await expect(book("15:00", nextTrial)).rejects.toThrow(/이 상담사에게/);
    await change(null);
    expect(await list(customerA)).toMatchObject([{ active: false }]);
  });
});
