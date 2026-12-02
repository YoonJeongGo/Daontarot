import { afterAll, beforeAll, expect, it } from "vitest";
import { createNativeBookingDb, actorBegin } from "./native-db";
import { IDS, migrationSql, seedBooking } from "../db/booking-db";
let fixture: Awaited<ReturnType<typeof createNativeBookingDb>>;
beforeAll(async () => {
  fixture = await createNativeBookingDb("availability_blocks");
  await fixture.db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  await seedBooking(fixture.db);
});
afterAll(async () => {
  await fixture?.close();
});
async function waitForLock(pid: number) {
  for (let i = 0; i < 100; i++) {
    const rows = await fixture.sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}`;
    if (rows[0]?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Expected an actual PostgreSQL lock wait on the second independent connection");
}
it("closure first: a concurrent new booking waits and rejects the committed closure", async () => {
  const first = fixture.connect(),
    second = fixture.connect();
  await actorBegin(first, IDS.tarotist);
  await actorBegin(second, IDS.customerA);
  const pids = await Promise.all([
    first`SELECT pg_backend_pid() pid`,
    second`SELECT pg_backend_pid() pid`,
  ]);
  expect(pids[0][0].pid).not.toBe(pids[1][0].pid);
  try {
    await first`SELECT save_tarotist_schedule_exception('40000000-0000-4000-8000-000000000010',${IDS.tarotistId},'2099-01-06','closed',NULL,NULL,30,'합성 휴무',NULL)`;
    let settled = false;
    const insert =
      second`INSERT INTO bookings(user_id,tarotist_id,booking_date,booking_time,price) VALUES(${IDS.customerA},${IDS.tarotistId},'2099-01-06','12:00',30000)`.then(
        () => {
          settled = true;
          return "";
        },
        (error) => {
          settled = true;
          return String(error.message);
        },
      );
    await waitForLock(pids[1][0].pid);
    expect(settled).toBe(false);
    await first`COMMIT`;
    expect(await insert).toMatch(/outside active availability/);
    await second`ROLLBACK`;
    expect(
      (await fixture.sql`SELECT count(*)::int n FROM bookings WHERE booking_date='2099-01-06'`)[0]
        .n,
    ).toBe(0);
  } finally {
    await first`ROLLBACK`;
    await second`ROLLBACK`;
  }
});
it("booking first: closure waits, reports the committed conflict, and never cancels that booking", async () => {
  const first = fixture.connect(),
    second = fixture.connect();
  await actorBegin(first, IDS.customerA);
  await actorBegin(second, IDS.tarotist);
  const pid = (await second`SELECT pg_backend_pid() pid`)[0].pid;
  try {
    await first`INSERT INTO bookings(id,user_id,tarotist_id,booking_date,booking_time,price) VALUES('30000000-0000-4000-8000-000000000011',${IDS.customerA},${IDS.tarotistId},'2099-01-07','12:00',30000)`;
    const close =
      second`SELECT save_tarotist_schedule_exception('40000000-0000-4000-8000-000000000011',${IDS.tarotistId},'2099-01-07','closed',NULL,NULL,30,'합성 휴무',NULL) result`.then(
        (row) => row,
      );
    await waitForLock(pid);
    await first`COMMIT`;
    expect((await close)[0].result.conflicts).toHaveLength(1);
    await second`COMMIT`;
    expect(
      (
        await fixture.sql`SELECT status FROM bookings WHERE id='30000000-0000-4000-8000-000000000011'`
      )[0].status,
    ).toBe("pending_payment");
  } finally {
    await first`ROLLBACK`;
    await second`ROLLBACK`;
  }
});
it("missing-block-row race: block first makes the waiting new booking fail without touching existing rights", async () => {
  const first = fixture.connect(),
    second = fixture.connect();
  await actorBegin(first, IDS.tarotist);
  await actorBegin(second, IDS.customerA);
  const pid = (await second`SELECT pg_backend_pid() pid`)[0].pid;
  try {
    expect((await fixture.sql`SELECT count(*)::int n FROM tarotist_customer_blocks`)[0].n).toBe(0);
    await first`SELECT set_tarotist_customer_block(${IDS.tarotistId},${IDS.customerA},true,'safety','합성 안전 사유',NULL)`;
    const insert =
      second`INSERT INTO bookings(user_id,tarotist_id,booking_date,booking_time,price) VALUES(${IDS.customerA},${IDS.tarotistId},'2099-01-08','12:00',30000)`.then(
        () => "",
        (error) => String(error.message),
      );
    await waitForLock(pid);
    await first`COMMIT`;
    expect(await insert).toMatch(/신규 예약/);
    await second`ROLLBACK`;
    expect((await fixture.sql`SELECT status FROM bookings WHERE id=${IDS.booking}`)[0].status).toBe(
      "pending_payment",
    );
  } finally {
    await first`ROLLBACK`;
    await second`ROLLBACK`;
  }
});
it("booking first: a new customer's block waits, preserves that booking, and blocks the next one", async () => {
  const first = fixture.connect(),
    second = fixture.connect();
  await actorBegin(first, IDS.customerB);
  await actorBegin(second, IDS.tarotist);
  const pid = (await second`SELECT pg_backend_pid() pid`)[0].pid;
  try {
    await first`INSERT INTO bookings(id,user_id,tarotist_id,booking_date,booking_time,price) VALUES('30000000-0000-4000-8000-000000000012',${IDS.customerB},${IDS.tarotistId},'2099-01-09','12:00',30000)`;
    const block =
      second`SELECT set_tarotist_customer_block(${IDS.tarotistId},${IDS.customerB},true,'safety','합성 안전 사유',NULL) result`.then(
        (row) => row,
      );
    await waitForLock(pid);
    await first`COMMIT`;
    expect((await block)[0].result.is_active).toBe(true);
    await second`COMMIT`;
    expect(
      (
        await fixture.sql`SELECT status FROM bookings WHERE id='30000000-0000-4000-8000-000000000012'`
      )[0].status,
    ).toBe("pending_payment");
    await actorBegin(first, IDS.customerB);
    await expect(
      first`INSERT INTO bookings(user_id,tarotist_id,booking_date,booking_time,price) VALUES(${IDS.customerB},${IDS.tarotistId},'2099-01-10','12:00',30000)`,
    ).rejects.toThrow(/신규 예약/);
  } finally {
    await first`ROLLBACK`;
    await second`ROLLBACK`;
  }
});
