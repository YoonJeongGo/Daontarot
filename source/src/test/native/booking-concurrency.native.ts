import { afterAll, beforeAll, expect, it } from "vitest";
import { createNativeBookingDb, actorBegin } from "./native-db";
import { IDS, seedBooking } from "../db/booking-db";
let fixture: Awaited<ReturnType<typeof createNativeBookingDb>>;
beforeAll(async () => {
  fixture = await createNativeBookingDb("booking");
  await seedBooking(fixture.db);
});
afterAll(async () => {
  await fixture?.close();
});
it("two independent connections serialize deposit vs cancellation and preserve the paid fact", async () => {
  const first = fixture.connect(),
    second = fixture.connect();
  await actorBegin(first, IDS.customerA);
  await actorBegin(second, IDS.customerA);
  const pids = await Promise.all([
    first`SELECT pg_backend_pid() AS pid`,
    second`SELECT pg_backend_pid() AS pid`,
  ]);
  expect(pids[0][0].pid).not.toBe(pids[1][0].pid);
  const paid = await first`SELECT * FROM report_booking_deposit(${IDS.booking},'합성 고객',NULL)`;
  let settled = false;
  const cancel = second`SELECT * FROM cancel_booking(${IDS.booking})`.then((r) => {
    settled = true;
    return r;
  });
  // Observe an actual server lock wait, rather than infer concurrency from a sleep.
  let waiting = false;
  for (let i = 0; i < 100; i++) {
    const rows =
      await fixture.sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pids[1][0].pid}`;
    if (rows[0]?.wait_event_type === "Lock") {
      waiting = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(waiting).toBe(true);
  expect(settled).toBe(false);
  await first`COMMIT`;
  expect((await cancel)[0]).toMatchObject({ status: "cancelled", refund_amount: 60000 });
  await second`COMMIT`;
  const result =
    await fixture.sql`SELECT status,paid_at,payment_status FROM bookings WHERE id=${IDS.booking}`;
  expect(result[0].status).toBe("cancelled");
  expect(result[0].paid_at).toEqual(paid[0].paid_at);
});
it("a committed cancellation makes a concurrent deposit fail instead of resurrecting the booking", async () => {
  const booking = "30000000-0000-4000-8000-000000000022";
  await seedBooking(fixture.db, { id: booking, booking_time: "12:00" });
  const a = fixture.connect(),
    b = fixture.connect();
  await actorBegin(a, IDS.customerA);
  await actorBegin(b, IDS.customerA);
  await a`SELECT * FROM cancel_booking(${booking})`;
  const attempt = b`SELECT * FROM report_booking_deposit(${booking},'합성 고객',NULL)`.then(
    () => ({ error: "" }),
    (e) => ({ error: String(e.message) }),
  );
  await a`COMMIT`;
  expect((await attempt).error).toMatch(/취소된 예약/);
  await b`ROLLBACK`;
  expect(
    (await fixture.sql`SELECT status,paid_at FROM bookings WHERE id=${booking}`)[0],
  ).toMatchObject({ status: "cancelled", paid_at: null });
});
