// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, IDS, asUser, seedBooking, migrationSql } from "./booking-db";
import {
  issueSandboxOrder,
  receiveDepositCallback,
  reconcileSandboxOrder,
  recoverSandboxQueue,
  type SandboxOrder,
  type SandboxStore,
  cancelSandboxPayment,
  type SandboxCancelProvider,
  type ProviderPayment,
} from "@/server/payment-sandbox-core";
import { LocalSimulatorProvider } from "@/server/payment-sandbox-provider";

let db: PGlite;
let serial = 0;
const config = {
  projectRef: "local-payment-fixture",
  environment: "simulation",
  merchantId: "local-simulator",
};
const store: SandboxStore = {
  async call<T>(action: string, orderId: string | null, payload: Record<string, unknown> = {}) {
    const result = await db.query<{ result: T }>(
      "SELECT public.payment_sandbox_backend($1,$2,$3::jsonb) AS result",
      [action, orderId, JSON.stringify({ ...payload, ...config })],
    );
    return result.rows[0].result;
  },
};
const provider = new LocalSimulatorProvider(store);
beforeAll(async () => {
  db = await createBookingDb({ withCreationNotifications: true });
  await db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await db.exec(`UPDATE private.payment_sandbox_config SET enabled=true,project_ref='local-payment-fixture';
    INSERT INTO private.payment_sandbox_users VALUES('${IDS.customerA}'),('${IDS.customerB}');
    UPDATE tarotists SET price_30min=50000;`);
}, 60_000);
afterAll(async () => {
  await db?.close();
});
async function order(user = IDS.customerA) {
  serial++;
  const bookingId = `30000000-0000-4000-9000-${String(serial).padStart(12, "0")}`;
  await seedBooking(db, {
    id: bookingId,
    user_id: user,
    booking_date: `2099-02-${String(serial).padStart(2, "0")}`,
    price: 50000,
    party_size: 1,
  });
  const result = await asUser(db, user, `SELECT payment_sandbox_begin('${bookingId}') AS o`);
  const created = (result.rows[0] as { o: SandboxOrder }).o;
  await issueSandboxOrder(store, provider, created.order_id);
  return created;
}
async function booking(o: SandboxOrder) {
  return (
    await db.query<Record<string, unknown>>(
      "SELECT status,payment_status,paid_at,refund_amount,confirmation_basis FROM bookings WHERE id=$1",
      [o.booking_id],
    )
  ).rows[0];
}
async function event(o: SandboxOrder, scenario = "deposit", amount?: number) {
  return store.call("sim_inject", o.order_id, { scenario, amount });
}
async function ready(o: SandboxOrder) {
  await db.query(
    "UPDATE payment_sandbox_orders SET last_checked_at=NULL,lease_until=NULL,next_retry_at=now() WHERE order_id=$1",
    [o.order_id],
  );
}

describe("payment sandbox real SQL subset (synthetic PGlite; no hosted provider)", () => {
  it("P01/P02/P06/P07 issued account stays unpaid; verified 50000 deposit is atomic and duplicate notifications are suppressed", async () => {
    const o = await order();
    await reconcileSandboxOrder(store, provider, o.order_id);
    expect(await booking(o)).toMatchObject({
      status: "pending_payment",
      payment_status: "unpaid",
      paid_at: null,
    });
    const e = await event(o);
    await receiveDepositCallback(store, provider, e);
    const providerPayment = await provider.lookup(o);
    await receiveDepositCallback(store, provider, {
      eventType: "PAYMENT_STATUS_CHANGED",
      createdAt: "2026-10-26T01:00:00",
      data: providerPayment,
    });
    const paid = await booking(o);
    expect(paid).toMatchObject({
      status: "confirmed",
      payment_status: "paid",
      confirmation_basis: "simulator_verified",
    });
    await receiveDepositCallback(store, provider, e);
    await ready(o);
    await reconcileSandboxOrder(store, provider, o.order_id);
    expect(await booking(o)).toEqual(paid);
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM payment_sandbox_events WHERE order_id=$1",
          [o.order_id],
        )
      ).rows[0].n,
    ).toBe(2);
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM notifications WHERE booking_id=$1 AND type='payment_sandbox'",
          [o.booking_id],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("P03/P05/P21 same amount different customers cannot steal another order or forge callback secret", async () => {
    const a = await order();
    const b = await order(IDS.customerB);
    const e = (await event(a)) as Record<string, unknown>;
    await expect(
      receiveDepositCallback(store, provider, { ...e, orderId: b.order_id }),
    ).rejects.toThrow(/verification/);
    await expect(
      receiveDepositCallback(store, provider, { ...e, secret: "forged" }),
    ).rejects.toThrow(/verification/);
    await expect(
      receiveDepositCallback(store, provider, { ...e, secret: undefined }),
    ).rejects.toThrow(/callback/);
    await receiveDepositCallback(store, provider, e);
    expect(await booking(a)).toMatchObject({ payment_status: "paid" });
    expect(await booking(b)).toMatchObject({ payment_status: "unpaid" });
  });
  it("P08/P09 old notification queries CURRENT state, later partial/full cancels are not dropped by paymentKey dedup", async () => {
    const o = await order();
    const old = await event(o);
    await receiveDepositCallback(store, provider, old);
    const partial = await event(o, "partial_cancel", 10000);
    await receiveDepositCallback(store, provider, partial);
    expect(await booking(o)).toMatchObject({ payment_status: "paid", refund_amount: 10000 });
    await receiveDepositCallback(store, provider, old);
    expect((await store.call<SandboxOrder>("get", o.order_id)).provider_status).toBe(
      "PARTIAL_CANCELED",
    );
    await receiveDepositCallback(store, provider, await event(o, "cancel"));
    expect(await booking(o)).toMatchObject({
      status: "cancelled",
      payment_status: "refunded",
      refund_amount: 50000,
    });
    await receiveDepositCallback(store, provider, old);
    expect(await booking(o)).toMatchObject({ payment_status: "refunded" });
  });
  it("P10/P11 provider and DB failures leave durable retry evidence and never prematurely confirm", async () => {
    const o = await order();
    const e = await event(o);
    await event(o, "provider_failure");
    await receiveDepositCallback(store, provider, e);
    expect(await booking(o)).toMatchObject({ payment_status: "unpaid" });
    await event(o, "db_failure");
    await receiveDepositCallback(store, provider, e);
    expect(await booking(o)).toMatchObject({ payment_status: "unpaid" });
    expect(
      (
        await db.query<{ state: string }>(
          "SELECT state FROM payment_sandbox_events WHERE order_id=$1",
          [o.order_id],
        )
      ).rows[0].state,
    ).toBe("pending");
    await event(o, "clear_faults");
    await receiveDepositCallback(store, provider, e);
    expect(await booking(o)).toMatchObject({ payment_status: "paid" });
  });
  it("P12 persisted receipt and expired lease recover in a newly constructed service (not full OS restart)", async () => {
    const o = await order();
    await event(o);
    await store.call("receive", o.order_id, {
      fingerprint: `restart-${o.order_id}`,
      eventType: "DEPOSIT_CALLBACK",
      transactionKey: "synthetic",
    });
    await store.call("claim", o.order_id);
    await db.query(
      "UPDATE payment_sandbox_orders SET lease_until=now()-interval '1 second',next_retry_at=now() WHERE order_id=$1",
      [o.order_id],
    );
    const newProvider = new LocalSimulatorProvider(store);
    await recoverSandboxQueue(store, newProvider);
    expect(await booking(o)).toMatchObject({ payment_status: "paid" });
  });
  it("P13 ambiguous issue response retries lookup of the SAME provider order, never creates another transaction", async () => {
    serial++;
    const bookingId = `30000000-0000-4000-9000-${String(serial).padStart(12, "0")}`;
    await seedBooking(db, {
      id: bookingId,
      booking_date: `2099-02-${String(serial).padStart(2, "0")}`,
      price: 50000,
      party_size: 1,
    });
    const o = (await asUser(db, IDS.customerA, `SELECT payment_sandbox_begin('${bookingId}') AS o`))
      .rows[0] as { o: SandboxOrder };
    let issued = 0;
    const lossy = {
      environment: "simulation" as const,
      lookup: provider.lookup.bind(provider),
      async issue(order: SandboxOrder) {
        issued++;
        await provider.issue(order);
        throw new Error("response dropped");
      },
    };
    await expect(issueSandboxOrder(store, lossy, o.o.order_id)).rejects.toThrow(/uncertain/);
    await issueSandboxOrder(store, lossy, o.o.order_id);
    expect(issued).toBe(1);
    expect((await store.call<SandboxOrder>("get", o.o.order_id)).issue_state).toBe("issued");
  });
  it("P14/P15 cancellation-before-apply and apply-before-cancellation never resurrect a cancelled reservation (sequential interleavings)", async () => {
    const o = await order();
    const e = await event(o);
    await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${o.booking_id}')`);
    await receiveDepositCallback(store, provider, e);
    expect(await booking(o)).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
    expect(await store.call<SandboxOrder>("get", o.order_id)).toMatchObject({
      provider_status: "DONE",
      exception_code: "late_deposit_review",
    });
    const second = await order();
    await receiveDepositCallback(store, provider, await event(second));
    const paidAt = (await booking(second)).paid_at;
    await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${second.booking_id}')`);
    expect(await booking(second)).toMatchObject({
      status: "cancelled",
      payment_status: "paid",
      paid_at: paidAt,
    });
  });
  it("P16 seven-role access, guarded RPC and privileged legacy payment writes cannot bypass verification", async () => {
    const o = await order();
    for (const actor of [
      IDS.customerA,
      IDS.customerB,
      IDS.tarotist,
      IDS.unrelatedTarotist,
      IDS.admin,
      IDS.ops,
    ]) {
      await expect(
        asUser(db, actor, `SELECT payment_sandbox_backend('get','${o.order_id}','{}')`),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(asUser(db, null, `SELECT payment_sandbox_access('list')`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(
        db,
        IDS.customerA,
        `SELECT * FROM report_booking_deposit('${o.booking_id}','합성',NULL)`,
      ),
    ).rejects.toThrow(/PG 주문/);
    await expect(
      asUser(db, IDS.admin, `SELECT * FROM set_booking_payment_status('${o.booking_id}','paid')`),
    ).rejects.toThrow(/provider verification/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `UPDATE bookings SET payment_route='self_report' WHERE id='${o.booking_id}'`,
      ),
    ).rejects.toThrow(/Protected|server controlled/);
    await expect(
      asUser(db, IDS.customerB, `SELECT payment_sandbox_access('reconcile','${o.order_id}')`),
    ).rejects.toThrow(/access denied/);
    await expect(
      asUser(db, IDS.customerA, `SELECT payment_sandbox_access('simulate','${o.order_id}')`),
    ).rejects.toThrow(/admin/);
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.admin]) {
      const rows = (await asUser(db, actor, "SELECT payment_sandbox_access('list') AS result"))
        .rows[0] as { result: unknown[] };
      expect(JSON.stringify(rows.result)).toContain(o.order_id);
      expect(JSON.stringify(rows.result)).not.toContain("secret");
    }
  });
  it("P17 cross DB and environments rejected; P22 duplicate create returns same immutable amount/order", async () => {
    const o = await order();
    const duplicate = (
      await asUser(db, IDS.customerA, `SELECT payment_sandbox_begin('${o.booking_id}') AS o`)
    ).rows[0] as { o: SandboxOrder };
    expect(duplicate.o.order_id).toBe(o.order_id);
    await expect(
      db.query("SELECT payment_sandbox_backend('get',$1,$2::jsonb)", [
        o.order_id,
        JSON.stringify({ ...config, projectRef: "wrong-db" }),
      ]),
    ).rejects.toThrow(/mismatch/);
    await expect(
      db.query("UPDATE bookings SET price=1 WHERE id=$1", [o.booking_id]),
    ).rejects.toThrow(/verification/);
  });
  it("P20 missed webhook is recovered by provider lookup; deposit error reverses paid state while preserving observation", async () => {
    const o = await order();
    await event(o, "missing_webhook");
    expect(await booking(o)).toMatchObject({ payment_status: "unpaid" });
    await reconcileSandboxOrder(store, provider, o.order_id);
    expect(await booking(o)).toMatchObject({ payment_status: "paid" });
    await receiveDepositCallback(store, provider, await event(o, "deposit_error"));
    expect(await booking(o)).toMatchObject({ payment_status: "unpaid", status: "pending_payment" });
    expect((await store.call<SandboxOrder>("get", o.order_id)).exception_code).toBe(
      "deposit_reversed_review",
    );
    expect((await booking(o)).paid_at).toBeTruthy();
  });
  it("P19 keeps synthetic creation, deposit reversal and expiry out of live ops events and main-account instructions", async () => {
    const before = (await db.query("SELECT count(*)::int AS n FROM ops_dashboard_events")).rows[0];
    const o = await order();
    const createdNotices = (
      await db.query<{ type: string; body: string }>(
        "SELECT type,body FROM notifications WHERE booking_id=$1",
        [o.booking_id],
      )
    ).rows;
    expect(createdNotices).toHaveLength(1);
    expect(createdNotices[0].type).toBe("payment_sandbox_booking");
    expect(createdNotices[0].body).not.toContain("입금 계좌");
    await receiveDepositCallback(store, provider, await event(o));
    await ready(o);
    await receiveDepositCallback(store, provider, await event(o, "deposit_error"));
    await db.query("UPDATE bookings SET payment_due_at=now()-interval '2 days' WHERE id=$1", [
      o.booking_id,
    ]);
    await db.exec(
      "SELECT notify_overdue_unpaid_bookings(); SELECT cancel_overdue_unpaid_bookings(0)",
    );
    expect(await booking(o)).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
    expect((await db.query("SELECT count(*)::int AS n FROM ops_dashboard_events")).rows[0]).toEqual(
      before,
    );
  });
  it("P19 excludes test bookings from operational SQL totals, rows and aging while retaining the existing self-report policy", async () => {
    const test = await order();
    await receiveDepositCallback(store, provider, await event(test));
    serial++;
    const liveId = `30000000-0000-4000-9000-${String(serial).padStart(12, "0")}`;
    await seedBooking(db, {
      id: liveId,
      booking_date: `2099-02-${String(serial).padStart(2, "0")}`,
      price: 50000,
      party_size: 1,
    });
    await asUser(
      db,
      IDS.customerA,
      `SELECT * FROM report_booking_deposit('${liveId}','합성 고객',NULL)`,
    );
    const totals = (
      await asUser(db, IDS.admin, "SELECT * FROM get_booking_ops_stats('2099-01-01','2099-12-31')")
    ).rows[0];
    expect(totals).toMatchObject({ total_bookings: 1, paid_amount: 50000 });
    const rows = (
      await asUser(db, IDS.admin, "SELECT * FROM list_booking_ops_rows('2099-01-01','2099-12-31')")
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: liveId });
    const aging = (await asUser(db, IDS.ops, "SELECT * FROM list_unpaid_aging()")).rows;
    expect(aging).toHaveLength(1);
    expect(aging[0]).toMatchObject({ id: liveId });
    expect(
      (await db.query("SELECT confirmation_basis FROM bookings WHERE id=$1", [liveId])).rows[0],
    ).toEqual({ confirmation_basis: "self_report" });
  });
  it("P11 committed database response loss is idempotent on provider retransmission", async () => {
    const o = await order();
    const e = await event(o);
    const responseLoss: SandboxStore = {
      async call<T>(action: string, id: string | null, payload: Record<string, unknown> = {}) {
        const result = await store.call<T>(action, id, payload);
        if (action === "apply")
          throw new Error("synthetic database acknowledgement lost after commit");
        return result;
      },
    };
    await receiveDepositCallback(responseLoss, provider, e);
    const saved = await booking(o);
    expect(saved).toMatchObject({ payment_status: "paid" });
    await receiveDepositCallback(store, provider, e);
    expect(await booking(o)).toEqual(saved);
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::int n FROM notifications WHERE booking_id=$1 AND type='payment_sandbox'",
          [o.booking_id],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("P08/P12 a new receipt during an in-flight provider GET remains pending instead of being consumed by an older snapshot", async () => {
    const o = await order();
    const racingProvider = {
      environment: "simulation" as const,
      issue: provider.issue.bind(provider),
      async lookup(current: SandboxOrder) {
        const waiting = await provider.lookup(current);
        await event(current);
        await store.call("receive", current.order_id, {
          fingerprint: `during-query-${current.order_id}`,
          eventType: "DEPOSIT_CALLBACK",
          transactionKey: "during-query",
        });
        return waiting;
      },
    };
    await reconcileSandboxOrder(store, racingProvider, o.order_id);
    expect(await booking(o)).toMatchObject({ payment_status: "unpaid" });
    expect(
      (await db.query("SELECT state FROM payment_sandbox_events WHERE order_id=$1", [o.order_id]))
        .rows[0],
    ).toEqual({ state: "pending" });
    await ready(o);
    await recoverSandboxQueue(store, provider);
    expect(await booking(o)).toMatchObject({ payment_status: "paid" });
    expect(
      (await db.query("SELECT state FROM payment_sandbox_events WHERE order_id=$1", [o.order_id]))
        .rows[0],
    ).toEqual({ state: "processed" });
  });
  it("P09/P13 provider-test cancellation request uses durable same-key retry after a lost response (provider mocked)", async () => {
    config.environment = "provider_test";
    config.merchantId = "synthetic-test-mid";
    await db.exec(
      "UPDATE private.payment_sandbox_config SET environment='provider_test',merchant_id='synthetic-test-mid'",
    );
    serial++;
    const id = `30000000-0000-4000-9000-${String(serial).padStart(12, "0")}`;
    await seedBooking(db, {
      id,
      booking_date: `2099-02-${String(serial).padStart(2, "0")}`,
      price: 50000,
      party_size: 1,
    });
    const o = (
      (await asUser(db, IDS.customerA, `SELECT payment_sandbox_begin('${id}') AS o`)).rows[0] as {
        o: SandboxOrder;
      }
    ).o;
    let current: ProviderPayment = {
      orderId: o.order_id,
      paymentKey: "synthetic-provider-key",
      mId: "synthetic-test-mid",
      currency: "KRW",
      totalAmount: 50000,
      balanceAmount: 50000,
      status: "DONE",
      method: "가상계좌",
      approvedAt: "2026-10-26T01:00:00+09:00",
      lastTransactionKey: "synthetic-paid",
      secret: "synthetic-per-payment",
      virtualAccount: {
        accountNumber: "X00000000",
        bankCode: "88",
        dueDate: "2026-10-27T01:00:00+09:00",
        refundStatus: "NONE",
      },
      cancels: [],
    };
    let calls = 0;
    let transfers = 0;
    const fakeProvider: SandboxCancelProvider = {
      environment: "provider_test",
      issue: async () => current,
      lookup: async () => current,
      cancellationBinding: () => "a".repeat(64),
      async cancel(_order, attempt) {
        calls++;
        if (transfers === 0) {
          transfers++;
          current = {
            ...current,
            status: "PARTIAL_CANCELED",
            balanceAmount: 40000,
            lastTransactionKey: "synthetic-cancel",
            virtualAccount: { ...current.virtualAccount!, refundStatus: "PENDING" },
            cancels: [
              {
                transactionKey: "synthetic-cancel",
                cancelAmount: attempt.amount,
                cancelStatus: "DONE",
              },
            ],
          };
          throw new Error("synthetic provider response lost after cancellation");
        }
        return current;
      },
    };
    await issueSandboxOrder(store, fakeProvider, o.order_id);
    await reconcileSandboxOrder(store, fakeProvider, o.order_id);
    const requestId = "40000000-0000-4000-8000-000000000001";
    const begin = `SELECT payment_sandbox_cancel_begin('${o.order_id}','${requestId}',10000)`;
    await expect(asUser(db, IDS.customerA, begin)).rejects.toThrow(/administrator/);
    await asUser(db, IDS.admin, begin);
    await expect(
      asUser(
        db,
        IDS.admin,
        `SELECT payment_sandbox_cancel_begin('${o.order_id}','40000000-0000-4000-8000-000000000002',10000)`,
      ),
    ).rejects.toThrow(/existing cancellation/);
    expect(await cancelSandboxPayment(store, fakeProvider, o.order_id, requestId)).toMatchObject({
      state: "uncertain",
    });
    await expect(
      store.call("cancel_claim", o.order_id, { requestId, binding: "b".repeat(64) }),
    ).rejects.toThrow(/credential/);
    expect(await cancelSandboxPayment(store, fakeProvider, o.order_id, requestId)).toMatchObject({
      state: "succeeded",
    });
    await asUser(db, IDS.admin, begin);
    expect(await cancelSandboxPayment(store, fakeProvider, o.order_id, requestId)).toMatchObject({
      state: "succeeded",
    });
    expect(calls).toBe(2);
    expect(transfers).toBe(1);
    expect(await booking(o)).toMatchObject({ payment_status: "paid", refund_amount: 10000 });
    expect(
      (
        await db.query("SELECT refund_status FROM payment_sandbox_orders WHERE order_id=$1", [
          o.order_id,
        ])
      ).rows[0],
    ).toEqual({ refund_status: "PENDING" });
    current = {
      ...current,
      status: "CANCELED",
      balanceAmount: 0,
      lastTransactionKey: "synthetic-final-cancel",
      cancels: [
        ...current.cancels!,
        { transactionKey: "synthetic-final-cancel", cancelAmount: 40000, cancelStatus: "DONE" },
      ],
    };
    await ready(o);
    await reconcileSandboxOrder(store, fakeProvider, o.order_id);
    expect(
      (
        await db.query("SELECT payment_status,refunded_at FROM bookings WHERE id=$1", [
          o.booking_id,
        ])
      ).rows[0],
    ).toEqual({ payment_status: "refunded", refunded_at: null });
    current = {
      ...current,
      virtualAccount: { ...current.virtualAccount!, refundStatus: "COMPLETED" },
    };
    await ready(o);
    await reconcileSandboxOrder(store, fakeProvider, o.order_id);
    expect(
      (
        await db.query<{ refunded_at: unknown }>("SELECT refunded_at FROM bookings WHERE id=$1", [
          o.booking_id,
        ])
      ).rows[0].refunded_at,
    ).toBeTruthy();
  });
});
