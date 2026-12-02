import { afterAll, beforeAll, expect, it } from "vitest";
import { createNativeBookingDb, actorBegin } from "./native-db";
import { IDS, seedBooking, migrationSql } from "../db/booking-db";
import {
  issueSandboxOrder,
  verifyPayment,
  type SandboxOrder,
  type SandboxStore,
} from "@/server/payment-sandbox-core";
import { LocalSimulatorProvider } from "@/server/payment-sandbox-provider";

let fixture: Awaited<ReturnType<typeof createNativeBookingDb>>;
let serial = 0;
const cfg = {
  projectRef: "local-native-payment",
  environment: "simulation",
  merchantId: "local-simulator",
};
const store: SandboxStore = {
  async call<T>(action: string, orderId: string | null, payload: Record<string, unknown> = {}) {
    const rows =
      await fixture.sql`SELECT payment_sandbox_backend(${action},${orderId},${fixture.sql.json({ ...payload, ...cfg } as never)}::jsonb) AS result`;
    return rows[0].result as T;
  },
};
const provider = new LocalSimulatorProvider(store);
beforeAll(async () => {
  fixture = await createNativeBookingDb("payment");
  await fixture.db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await fixture.sql
    .unsafe(
      `UPDATE private.payment_sandbox_config SET enabled=true,project_ref='local-native-payment'; INSERT INTO private.payment_sandbox_users VALUES('${IDS.customerA}'); UPDATE tarotists SET price_30min=50000;`,
    )
    .simple();
});
afterAll(async () => {
  await fixture?.close();
});
async function unpaidBooking() {
  serial++;
  const id = `30000000-0000-4000-9000-${String(serial).padStart(12, "0")}`;
  await seedBooking(fixture.db, {
    id,
    booking_date: `2099-03-${String(serial).padStart(2, "0")}`,
    price: 50000,
    party_size: 1,
  });
  return id;
}
async function pendingPayment() {
  const id = await unpaidBooking();
  const caller = fixture.connect();
  await actorBegin(caller, IDS.customerA);
  const o = (await caller`SELECT payment_sandbox_begin(${id}) AS result`)[0].result as SandboxOrder;
  await caller`COMMIT`;
  await issueSandboxOrder(store, provider, o.order_id);
  await store.call("sim_inject", o.order_id, { scenario: "deposit" });
  const claim = await store.call<{ order: SandboxOrder; token: string }>("claim", o.order_id);
  const snapshot = verifyPayment(claim.order, await provider.lookup(claim.order));
  return {
    o,
    payload: JSON.stringify({
      ...cfg,
      ...snapshot,
      token: claim.token,
      version: claim.order.version,
    }),
  };
}
async function waitForLock(pid: number) {
  for (let i = 0; i < 100; i++) {
    if (
      (await fixture.sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}`)[0]
        ?.wait_event_type === "Lock"
    )
      return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

it("P14 real two-connection cancellation lock precedes verified deposit: records late payment without resurrection", async () => {
  const { o, payload } = await pendingPayment();
  const cancel = fixture.connect(),
    apply = fixture.connect();
  await actorBegin(cancel, IDS.customerA);
  await apply`BEGIN`;
  try {
    const pidA = (await cancel`SELECT pg_backend_pid() AS pid`)[0].pid;
    const pidB = (await apply`SELECT pg_backend_pid() AS pid`)[0].pid;
    expect(pidA).not.toBe(pidB);
    await cancel`SELECT * FROM cancel_booking(${o.booking_id})`;
    let settled = false;
    const pending =
      apply`SELECT payment_sandbox_backend('apply',${o.order_id},${apply.json(JSON.parse(payload))}::jsonb) AS result`.then(
        (rows) => {
          settled = true;
          return rows;
        },
      );
    expect(await waitForLock(pidB)).toBe(true);
    expect(settled).toBe(false);
    await cancel`COMMIT`;
    expect((await pending)[0].result).toMatchObject({ exception: "late_deposit_review" });
    await apply`COMMIT`;
    expect(
      (await fixture.sql`SELECT status,payment_status FROM bookings WHERE id=${o.booking_id}`)[0],
    ).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
    expect(
      (
        await fixture.sql`SELECT provider_status,first_deposit_at FROM payment_sandbox_orders WHERE order_id=${o.order_id}`
      )[0],
    ).toMatchObject({ provider_status: "DONE" });
  } finally {
    await cancel`ROLLBACK`;
    await apply`ROLLBACK`;
  }
});

it("P14 opposite real connection ordering preserves observed paid_at and separates service cancellation from provider refund", async () => {
  const { o, payload } = await pendingPayment();
  const apply = fixture.connect(),
    cancel = fixture.connect();
  await apply`BEGIN`;
  await actorBegin(cancel, IDS.customerA);
  try {
    await apply`SELECT payment_sandbox_backend('apply',${o.order_id},${apply.json(JSON.parse(payload))}::jsonb)`;
    const pid = (await cancel`SELECT pg_backend_pid() AS pid`)[0].pid;
    const pending = cancel`SELECT * FROM cancel_booking(${o.booking_id})`.then((rows) => rows);
    expect(await waitForLock(pid)).toBe(true);
    await apply`COMMIT`;
    await pending;
    await cancel`COMMIT`;
    const b = (
      await fixture.sql`SELECT status,payment_status,paid_at,refunded_at FROM bookings WHERE id=${o.booking_id}`
    )[0];
    expect(b).toMatchObject({ status: "cancelled", payment_status: "paid", refunded_at: null });
    expect(b.paid_at).toBeTruthy();
  } finally {
    await cancel`ROLLBACK`;
    await apply`ROLLBACK`;
  }
});

it("P22 two real concurrent order requests serialize on the booking and return one immutable attempt", async () => {
  const bookingId = await unpaidBooking();
  const a = fixture.connect(),
    b = fixture.connect();
  await actorBegin(a, IDS.customerA);
  await actorBegin(b, IDS.customerA);
  try {
    const first = (await a`SELECT payment_sandbox_begin(${bookingId}) AS result`)[0].result;
    const pid = (await b`SELECT pg_backend_pid() AS pid`)[0].pid;
    const second = b`SELECT payment_sandbox_begin(${bookingId}) AS result`.then(
      (rows) => rows[0].result,
    );
    expect(await waitForLock(pid)).toBe(true);
    await a`COMMIT`;
    expect((await second).order_id).toBe(first.order_id);
    await b`COMMIT`;
    expect(
      (
        await fixture.sql`SELECT count(*)::int AS n FROM payment_sandbox_orders WHERE booking_id=${bookingId}`
      )[0].n,
    ).toBe(1);
  } finally {
    await a`ROLLBACK`;
    await b`ROLLBACK`;
  }
});

it("P16 service_role direct write and caller-set GUC cannot fake sandbox verification", async () => {
  const { o } = await pendingPayment();
  const client = fixture.connect();
  await client
    .unsafe(
      "BEGIN; SET LOCAL ROLE service_role; SELECT set_config('app.payment_verified','true',true)",
    )
    .simple();
  try {
    await expect(
      client`UPDATE bookings SET paid_at=now(),payment_status='paid',status='confirmed' WHERE id=${o.booking_id}`,
    ).rejects.toThrow(/provider verification/);
  } finally {
    await client`ROLLBACK`;
  }
  expect(
    (await fixture.sql`SELECT payment_status FROM bookings WHERE id=${o.booking_id}`)[0]
      .payment_status,
  ).toBe("unpaid");
});
