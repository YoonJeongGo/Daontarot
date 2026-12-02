import {
  SandboxError,
  type SandboxEnvironment,
  type SandboxOrder,
  type SandboxProvider,
  type ProviderPayment,
  type SandboxStore,
  type SandboxCancellation,
  digest,
} from "./payment-sandbox-core";

export type SandboxConfig = {
  environment: SandboxEnvironment;
  projectRef: string;
  merchantId: string;
  supabaseUrl: string;
  secretKey?: string;
  webhookUrl?: string;
};
export function readSandboxConfig(
  env: Record<string, string | undefined> = process.env,
): SandboxConfig {
  if (env.NODE_ENV === "production" || env.PAYMENT_SANDBOX_ENABLED !== "true")
    throw new SandboxError("sandbox_disabled");
  const environment = env.PAYMENT_SANDBOX_MODE;
  if (environment !== "simulation" && environment !== "provider_test")
    throw new SandboxError("invalid_sandbox_mode");
  if (
    env.PAYMENT_SANDBOX_ISOLATED_CONFIRMED !== "true" ||
    !env.PAYMENT_SANDBOX_PROJECT_REF ||
    !env.PAYMENT_SANDBOX_SUPABASE_URL ||
    env.SUPABASE_URL !== env.PAYMENT_SANDBOX_SUPABASE_URL
  )
    throw new SandboxError("isolated_database_not_confirmed");
  const url = new URL(env.PAYMENT_SANDBOX_SUPABASE_URL);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!loopback &&
      (url.protocol !== "https:" ||
        url.hostname !== `${env.PAYMENT_SANDBOX_PROJECT_REF}.supabase.co`))
  )
    throw new SandboxError("sandbox_database_mismatch");
  if (loopback && !env.PAYMENT_SANDBOX_PROJECT_REF.startsWith("local-"))
    throw new SandboxError("sandbox_database_mismatch");
  const config: SandboxConfig = {
    environment,
    projectRef: env.PAYMENT_SANDBOX_PROJECT_REF,
    supabaseUrl: url.origin,
    merchantId: "local-simulator",
  };
  if (environment === "provider_test") {
    const secretKey = env.PAYMENT_SANDBOX_TOSS_SECRET_KEY;
    if (
      !secretKey?.startsWith("test_sk_") ||
      secretKey.length < 20 ||
      !env.PAYMENT_SANDBOX_TOSS_MID ||
      env.PAYMENT_SANDBOX_OWN_MID_CONFIRMED !== "true"
    )
      throw new SandboxError("verified_test_merchant_required");
    const callback = new URL(env.PAYMENT_SANDBOX_WEBHOOK_URL ?? "http://invalid");
    if (
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash ||
      callback.pathname !== "/api/public/payments/toss-test" ||
      env.PAYMENT_SANDBOX_WEBHOOK_APPROVED !== "true"
    )
      throw new SandboxError("approved_test_webhook_required");
    config.secretKey = secretKey;
    config.merchantId = env.PAYMENT_SANDBOX_TOSS_MID;
    config.webhookUrl = callback.toString();
  }
  return config;
}

// API v1, direct REST issuance; no browser SDK/client-key pairing is used.
// Official API host is identical for test/live; only an explicitly checked test
// secret is accepted. No configurable provider host and no live-key fallback.
export class TossTestProvider implements SandboxProvider {
  readonly environment = "provider_test" as const;
  constructor(
    private readonly config: SandboxConfig,
    private readonly request: typeof fetch = fetch,
  ) {
    if (config.environment !== "provider_test" || !config.secretKey?.startsWith("test_sk_"))
      throw new SandboxError("test_key_required");
  }
  private async call(
    path: string,
    body?: object,
    idempotencyKey?: string,
  ): Promise<ProviderPayment> {
    const response = await this.request(`https://api.tosspayments.com${path}`, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.config.secretKey}:`).toString("base64")}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok)
      throw new SandboxError(
        response.status === 404 ? "provider_order_not_found" : "provider_request_failed",
      );
    return (await response.json()) as ProviderPayment;
  }
  issue(order: SandboxOrder) {
    return this.call(
      "/v1/virtual-accounts",
      {
        orderId: order.order_id,
        amount: order.expected_amount,
        orderName: "다온 격리 테스트 상담",
        customerName: "합성 테스트 고객",
        bank: "88",
        validHours: 24,
        cashReceipt: { type: "미발행" },
      },
      `issue-${order.order_id}`,
    );
  }
  lookup(order: SandboxOrder) {
    return this.call(
      order.payment_key
        ? `/v1/payments/${encodeURIComponent(order.payment_key)}`
        : `/v1/payments/orders/${encodeURIComponent(order.order_id)}`,
    );
  }
  private refundDestination() {
    const env = process.env;
    const bank = env.PAYMENT_SANDBOX_REFUND_BANK ?? "";
    const accountNumber = env.PAYMENT_SANDBOX_REFUND_ACCOUNT ?? "";
    const holderName = env.PAYMENT_SANDBOX_REFUND_HOLDER ?? "";
    if (
      env.PAYMENT_SANDBOX_REFUND_CONFIRMED !== "true" ||
      !/^\d{2,3}$/.test(bank) ||
      !/^\d{1,20}$/.test(accountNumber) ||
      !holderName.trim() ||
      holderName.length > 60
    )
      throw new SandboxError("verified_synthetic_refund_destination_required");
    return { bank, accountNumber, holderName };
  }
  cancellationBinding(order: SandboxOrder) {
    return digest(
      JSON.stringify({
        key: this.config.secretKey,
        destination: this.refundDestination(),
        paymentKey: order.payment_key,
        reason: "격리 환경 테스트 취소",
      }),
    );
  }
  cancel(order: SandboxOrder, attempt: SandboxCancellation) {
    if (
      order.environment !== "provider_test" ||
      !order.payment_key ||
      !order.order_id.startsWith("tst_") ||
      attempt.order_id !== order.order_id ||
      !Number.isSafeInteger(attempt.amount) ||
      attempt.amount <= 0
    )
      throw new SandboxError("invalid_test_cancellation");
    const destination = this.refundDestination();
    return this.call(
      `/v1/payments/${encodeURIComponent(order.payment_key)}/cancel`,
      {
        cancelReason: "격리 환경 테스트 취소",
        cancelAmount: attempt.amount,
        currency: "KRW",
        ...(attempt.was_waiting ? {} : { refundReceiveAccount: destination }),
      },
      `cancel-${attempt.request_id}`,
    );
  }
}

// Independent durable ledger, separate from bookings/orders. Its state changes
// NEVER write booking payment fields. The shared GET/verify/apply pipeline does.
export class LocalSimulatorProvider implements SandboxProvider {
  readonly environment = "simulation" as const;
  constructor(private readonly store: SandboxStore) {}
  issue(order: SandboxOrder) {
    return this.store.call<ProviderPayment>("sim_issue", order.order_id);
  }
  lookup(order: SandboxOrder) {
    return this.store.call<ProviderPayment>("sim_get", order.order_id);
  }
}
