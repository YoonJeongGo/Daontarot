import { expect, it } from "vitest";
import { runPaymentProcessRestart } from "./payment-restart-harness";

it("P12 real worker termination after durable receipt recovers in a different process after the real lease expires", async () => {
  const result = await runPaymentProcessRestart();
  expect(result.terminated.checkpoint).toBe(true);
  expect(result.terminated.code === 0 && result.terminated.signal === null).toBe(false);
  expect(result.restarted.code).toBe(0);
  expect(result.restarted.pid).not.toBe(result.terminated.pid);
  expect(result.recovery).toMatchObject({
    result: "PASS",
    externalHttpCalls: 0,
    observedDurableBefore: { payment_status: "unpaid", leased: true, pending: 1 },
    after: { payment_status: "paid", status: "confirmed", processed: 1, notifications: 1 },
    duplicate: { receipts: 1, notifications: 1 },
  });
  expect(result.recovery.leaseWaitMs).toBeGreaterThan(25_000);
  console.log(`Local process restart evidence: ${result.directory}`);
}, 60_000);
