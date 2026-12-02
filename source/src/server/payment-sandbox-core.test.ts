// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  digest,
  issueSandboxOrder,
  parseDepositCallback,
  verifyPayment,
  verifySecret,
  type ProviderPayment,
  type SandboxOrder,
  type SandboxCancellation,
  type SandboxStore,
} from "./payment-sandbox-core";
import { readSandboxConfig, TossTestProvider } from "./payment-sandbox-provider";

const id = "tst_30000000-0000-4000-8000-000000000001";
const order: SandboxOrder = {
  order_id: id,
  booking_id: "booking-a",
  user_id: "customer-a",
  environment: "provider_test",
  provider: "toss",
  expected_amount: 50000,
  currency: "KRW",
  merchant_id: "synthetic-mid",
  payment_key: "synthetic-key-a",
  version: 0,
  issue_state: "issued",
  provider_status: null,
  balance_amount: null,
  exception_code: null,
};
const payment: ProviderPayment = {
  orderId: id,
  paymentKey: "synthetic-key-a",
  mId: "synthetic-mid",
  currency: "KRW",
  totalAmount: 50000,
  balanceAmount: 50000,
  status: "DONE",
  method: "가상계좌",
  approvedAt: "2026-10-26T01:00:00+09:00",
  lastTransactionKey: "synthetic-transaction",
  secret: "synthetic-callback-secret",
  virtualAccount: {
    accountNumber: "X00000000",
    bankCode: "88",
    dueDate: "2026-10-27T01:00:00+09:00",
  },
  cancels: [],
};
const env: Record<string, string> = {
  NODE_ENV: "test",
  PAYMENT_SANDBOX_ENABLED: "true",
  PAYMENT_SANDBOX_MODE: "provider_test",
  PAYMENT_SANDBOX_ISOLATED_CONFIRMED: "true",
  PAYMENT_SANDBOX_PROJECT_REF: "synthetic-isolated",
  PAYMENT_SANDBOX_SUPABASE_URL: "https://synthetic-isolated.supabase.co",
  SUPABASE_URL: "https://synthetic-isolated.supabase.co",
  PAYMENT_SANDBOX_TOSS_SECRET_KEY: "test_sk_synthetic_never_sent",
  PAYMENT_SANDBOX_TOSS_MID: "synthetic-mid",
  PAYMENT_SANDBOX_OWN_MID_CONFIRMED: "true",
  PAYMENT_SANDBOX_WEBHOOK_URL: "https://sandbox.example.invalid/api/public/payments/toss-test",
  PAYMENT_SANDBOX_WEBHOOK_APPROVED: "true",
};
afterEach(() => vi.unstubAllEnvs());
describe("sandbox provider validation (mocked transport; never provider connection evidence)", () => {
  it("test cancel refuses an unverified refund destination before fetch, then uses only server config and persisted idempotency key", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(payment)));
    const adapter = new TossTestProvider(readSandboxConfig(env), request);
    const attempt: SandboxCancellation = {
      request_id: "40000000-0000-4000-8000-000000000001",
      order_id: order.order_id,
      amount: 10000,
      expected_balance: 50000,
      was_waiting: false,
      state: "prepared",
      requested_at: null,
    };
    expect(() => adapter.cancel(order, attempt)).toThrow(/refund_destination/);
    expect(request).not.toHaveBeenCalled();
    vi.stubEnv("PAYMENT_SANDBOX_REFUND_CONFIRMED", "true");
    vi.stubEnv("PAYMENT_SANDBOX_REFUND_BANK", "88");
    vi.stubEnv("PAYMENT_SANDBOX_REFUND_ACCOUNT", "00000000");
    vi.stubEnv("PAYMENT_SANDBOX_REFUND_HOLDER", "합성 테스트");
    await adapter.cancel(order, attempt);
    await adapter.cancel(order, attempt);
    expect(request.mock.calls[0][0]).toBe(
      "https://api.tosspayments.com/v1/payments/synthetic-key-a/cancel",
    );
    expect(request.mock.calls[0][1]?.headers).toMatchObject({
      "Idempotency-Key": `cancel-${attempt.request_id}`,
    });
    expect(request.mock.calls[1][1]?.body).toBe(request.mock.calls[0][1]?.body);
    expect(JSON.parse(request.mock.calls[0][1]?.body as string)).toMatchObject({
      cancelAmount: 10000,
      currency: "KRW",
      refundReceiveAccount: { bank: "88", accountNumber: "00000000", holderName: "합성 테스트" },
    });
  });
  it("P02 verifies expected 50000 snapshot without exposing per-payment secret", () => {
    const verified = verifyPayment(order, payment);
    expect(verified).toMatchObject({
      status: "DONE",
      totalAmount: 50000,
      secretHash: digest(payment.secret!),
    });
    expect(JSON.stringify(verified)).not.toContain(payment.secret);
  });
  it.each([
    ["P03 wrong order", { orderId: "tst_other" }],
    ["P03 wrong paymentKey", { paymentKey: "other-key" }],
    ["P04 wrong amount", { totalAmount: 49999 }],
    ["P04 wrong currency", { currency: "USD" }],
    ["P17 wrong merchant", { mId: "another-merchant" }],
    [
      "P17 non-test account",
      { virtualAccount: { ...payment.virtualAccount!, accountNumber: "123456" } },
    ],
    ["P09 incoherent cancellation", { balanceAmount: 40000 }],
    [
      "P09 malformed cancellation",
      { cancels: [{ transactionKey: "cancel-a", cancelAmount: -100, cancelStatus: "DONE" }] },
    ],
  ])("%s is rejected", (_, patch) => {
    expect(() => verifyPayment(order, { ...payment, ...patch } as ProviderPayment)).toThrow();
  });
  it("P05 official per-payment secret comparison rejects missing/wrong; accepts both documented VA event shapes", () => {
    expect(verifySecret(undefined, digest(payment.secret!))).toBe(false);
    expect(verifySecret("wrong", digest(payment.secret!))).toBe(false);
    expect(verifySecret(payment.secret, digest(payment.secret!))).toBe(true);
    expect(
      parseDepositCallback({
        orderId: id,
        transactionKey: "t",
        status: "DONE",
        createdAt: "2026-10-26T01:00:00",
        secret: payment.secret,
      }).eventType,
    ).toBe("DEPOSIT_CALLBACK");
    expect(
      parseDepositCallback({
        eventType: "PAYMENT_STATUS_CHANGED",
        createdAt: "2026-10-26T01:00:00",
        data: payment,
      }).eventType,
    ).toBe("PAYMENT_STATUS_CHANGED");
    expect(() => parseDepositCallback({ eventType: "payout.changed", data: payment })).toThrow(
      /unsupported/,
    );
  });
  it.each([
    ["production", { NODE_ENV: "production" }],
    ["live key", { PAYMENT_SANDBOX_TOSS_SECRET_KEY: "live_sk_synthetic" }],
    ["wrong DB", { SUPABASE_URL: "https://other.supabase.co" }],
    ["missing key", { PAYMENT_SANDBOX_TOSS_SECRET_KEY: "" }],
    ["unapproved webhook", { PAYMENT_SANDBOX_WEBHOOK_APPROVED: "false" }],
    ["unconfirmed own merchant", { PAYMENT_SANDBOX_OWN_MID_CONFIRMED: "false" }],
    [
      "insecure remote DB",
      {
        SUPABASE_URL: "http://synthetic-isolated.supabase.co",
        PAYMENT_SANDBOX_SUPABASE_URL: "http://synthetic-isolated.supabase.co",
      },
    ],
  ])("P17 rejects %s without live fallback", (_, patch) => {
    expect(() => readSandboxConfig({ ...env, ...patch })).toThrow();
  });
  it("normal issuance and lookup need no refund destination and use server amount, stable idempotency and exact host", async () => {
    vi.stubEnv("PAYMENT_SANDBOX_REFUND_CONFIRMED", undefined);
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(payment), { status: 200 }));
    const provider = new TossTestProvider(readSandboxConfig(env), request);
    await provider.issue(order);
    await provider.lookup(order);
    expect(request.mock.calls[0][0]).toBe("https://api.tosspayments.com/v1/virtual-accounts");
    const options = request.mock.calls[0][1]!;
    expect(JSON.parse(options.body as string)).toMatchObject({ orderId: id, amount: 50000 });
    expect(options.headers).toMatchObject({ "Idempotency-Key": `issue-${id}` });
    expect(options.redirect).toBe("error");
    expect(options.body).not.toContain("customerEmail");
    expect(options.body).not.toContain("customerMobilePhone");
    expect(request.mock.calls[1][0]).toBe(
      "https://api.tosspayments.com/v1/payments/synthetic-key-a",
    );
  });
  it("P13 lost issuance response followed by official GET secret=null stays unresolved without a second issuance", async () => {
    const stored: SandboxOrder = { ...order, payment_key: null, issue_state: "new" };
    const actions: string[] = [];
    let claimed = false;
    const store: SandboxStore = {
      async call<T>(action: string): Promise<T> {
        actions.push(action);
        if (action === "get") return { ...stored } as T;
        if (action === "issue_claim") {
          const acquired = !claimed;
          claimed = true;
          return { acquired } as T;
        }
        if (action === "issue_uncertain") {
          stored.issue_state = "uncertain";
          return {} as T;
        }
        throw new Error(`Unexpected storage action: ${action}`);
      },
    };
    // Toss documents that GET hides the per-payment secret. The local simulator
    // returns it, so its successful recovery is not proof of this provider case.
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("synthetic lost issuance response"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...payment, secret: null })));
    const provider = new TossTestProvider(readSandboxConfig(env), request);
    await expect(issueSandboxOrder(store, provider, id)).rejects.toThrow(
      "issuance_uncertain_reconcile_required",
    );
    await expect(issueSandboxOrder(store, provider, id)).rejects.toThrow("missing_callback_secret");
    expect(request.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
      ["https://api.tosspayments.com/v1/virtual-accounts", "POST"],
      [`https://api.tosspayments.com/v1/payments/orders/${id}`, "GET"],
    ]);
    expect(stored).toMatchObject({ issue_state: "uncertain", payment_key: null });
    expect(actions).not.toContain("issue_save");
    expect(actions).not.toContain("apply");
  });
});
