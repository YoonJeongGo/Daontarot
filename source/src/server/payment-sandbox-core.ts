import { createHash, timingSafeEqual } from "node:crypto";

export type SandboxEnvironment = "simulation" | "provider_test";
export type ProviderStatus =
  | "WAITING_FOR_DEPOSIT"
  | "DONE"
  | "PARTIAL_CANCELED"
  | "CANCELED"
  | "ABORTED"
  | "EXPIRED";
export type SandboxOrder = {
  order_id: string;
  booking_id: string;
  user_id: string;
  environment: SandboxEnvironment;
  provider: "simulator" | "toss";
  expected_amount: number;
  currency: "KRW";
  merchant_id: string;
  payment_key: string | null;
  secret_hash?: string | null;
  provider_status: string | null;
  balance_amount: number | null;
  version: number;
  issue_state: string;
  exception_code: string | null;
  account_label?: string | null;
  last_checked_at?: string | null;
};
export type ProviderPayment = {
  orderId: string;
  paymentKey: string;
  mId: string;
  currency: string;
  totalAmount: number;
  balanceAmount: number;
  status: ProviderStatus;
  method: string;
  approvedAt: string | null;
  lastTransactionKey: string | null;
  secret?: string;
  virtualAccount?: {
    accountNumber: string;
    bankCode: string;
    dueDate: string;
    refundStatus?: string;
  };
  cancels?: { transactionKey: string; cancelAmount: number; cancelStatus: string }[];
};
export type VerifiedSnapshot = {
  paymentKey: string;
  status: ProviderStatus;
  balanceAmount: number;
  totalAmount: number;
  transactionKey: string | null;
  approvedAt: string | null;
  snapshotHash: string;
  canceledAmount: number;
  secretHash?: string;
  accountLabel?: string;
  refundStatus?: string | null;
};
export interface SandboxStore {
  call<T = unknown>(
    action: string,
    orderId: string | null,
    payload?: Record<string, unknown>,
  ): Promise<T>;
}
export interface SandboxProvider {
  environment: SandboxEnvironment;
  issue(order: SandboxOrder): Promise<ProviderPayment>;
  lookup(order: SandboxOrder): Promise<ProviderPayment>;
}
export class SandboxError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "SandboxError";
  }
}
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function verifySecret(secret: unknown, expectedHash: unknown) {
  if (
    typeof secret !== "string" ||
    !secret ||
    secret.length > 500 ||
    typeof expectedHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedHash)
  )
    return false;
  return timingSafeEqual(Buffer.from(digest(secret), "hex"), Buffer.from(expectedHash, "hex"));
}

// Whitelist the Payment response. Raw provider payloads, names, account details,
// authorization and the per-payment callback secret never reach logs or UI.
export function verifyPayment(order: SandboxOrder, payment: ProviderPayment): VerifiedSnapshot {
  const reject = (code: string): never => {
    throw new SandboxError(code);
  };
  if (!order.order_id.startsWith(order.environment === "simulation" ? "sim_" : "tst_"))
    reject("environment_mismatch");
  if ((order.environment === "simulation") !== (order.provider === "simulator"))
    reject("provider_mismatch");
  if (
    payment.orderId !== order.order_id ||
    !payment.paymentKey ||
    (order.payment_key && payment.paymentKey !== order.payment_key)
  )
    reject("order_payment_key_mismatch");
  if (payment.mId !== order.merchant_id) reject("merchant_mismatch");
  if (
    payment.currency !== "KRW" ||
    payment.totalAmount !== order.expected_amount ||
    !Number.isSafeInteger(payment.totalAmount) ||
    payment.totalAmount <= 0
  )
    reject("amount_currency_mismatch");
  if (
    payment.method !== "가상계좌" ||
    !payment.virtualAccount ||
    (order.environment === "provider_test" && !payment.virtualAccount.accountNumber.startsWith("X"))
  )
    reject("not_test_virtual_account");
  if (
    !["WAITING_FOR_DEPOSIT", "DONE", "PARTIAL_CANCELED", "CANCELED", "ABORTED", "EXPIRED"].includes(
      payment.status,
    )
  )
    reject("unsupported_provider_state");
  if (
    !Number.isSafeInteger(payment.balanceAmount) ||
    payment.balanceAmount < 0 ||
    payment.balanceAmount > payment.totalAmount
  )
    reject("invalid_balance");
  const cancels = payment.cancels ?? [];
  if (
    !Array.isArray(cancels) ||
    cancels.some(
      (c) => !Number.isSafeInteger(c.cancelAmount) || c.cancelAmount <= 0 || !c.transactionKey,
    )
  )
    reject("invalid_cancellations");
  const completed = cancels.filter((c) => c.cancelStatus === "DONE");
  if (new Set(completed.map((c) => c.transactionKey)).size !== completed.length)
    reject("duplicate_cancellation");
  const canceledAmount = completed.reduce((sum, c) => sum + c.cancelAmount, 0);
  if (
    ["DONE", "PARTIAL_CANCELED", "CANCELED"].includes(payment.status) &&
    payment.totalAmount - canceledAmount !== payment.balanceAmount
  ) {
    // An account canceled before any deposit has no cancellation transaction.
    if (
      !(
        payment.status === "CANCELED" &&
        !payment.approvedAt &&
        payment.balanceAmount === 0 &&
        canceledAmount === 0
      )
    )
      reject("cancellation_balance_mismatch");
  }
  if (payment.status === "DONE" && canceledAmount !== 0) reject("invalid_done_balance");
  if (payment.status === "PARTIAL_CANCELED" && !(canceledAmount > 0 && payment.balanceAmount > 0))
    reject("invalid_partial_cancel");
  if (payment.status === "CANCELED" && payment.balanceAmount !== 0)
    reject("invalid_cancel_balance");
  if (
    ["DONE", "PARTIAL_CANCELED"].includes(payment.status) &&
    (!payment.approvedAt || !Number.isFinite(Date.parse(payment.approvedAt)))
  )
    reject("missing_approval_time");
  const snapshot = {
    paymentKey: payment.paymentKey,
    status: payment.status,
    totalAmount: payment.totalAmount,
    balanceAmount: payment.balanceAmount,
    approvedAt: payment.approvedAt,
    transactionKey: payment.lastTransactionKey,
    canceledAmount,
    refundStatus: payment.virtualAccount?.refundStatus ?? null,
  };
  return {
    ...snapshot,
    snapshotHash: digest(JSON.stringify(snapshot)),
    ...(payment.secret ? { secretHash: digest(payment.secret) } : {}),
    accountLabel:
      order.environment === "simulation"
        ? "LOCAL-SIMULATED-ACCOUNT"
        : `${payment.virtualAccount!.bankCode} X••••${payment.virtualAccount!.accountNumber.slice(-4)}`,
  };
}

export async function issueSandboxOrder(
  store: SandboxStore,
  provider: SandboxProvider,
  orderId: string,
) {
  const order = await store.call<SandboxOrder>("get", orderId);
  if (order.environment !== provider.environment) throw new SandboxError("environment_mismatch");
  if (order.payment_key) return order;
  // Reserve issuance BEFORE the network call. An ambiguous response remains an
  // unresolved attempt; retry performs GET by the SAME order, never a new POST.
  const claim = await store.call<{ acquired: boolean }>("issue_claim", orderId);
  let payment: ProviderPayment;
  try {
    payment = claim.acquired ? await provider.issue(order) : await provider.lookup(order);
  } catch {
    await store.call("issue_uncertain", orderId);
    throw new SandboxError("issuance_uncertain_reconcile_required");
  }
  const verified = verifyPayment(order, payment);
  if (!verified.secretHash) throw new SandboxError("missing_callback_secret");
  await store.call("issue_save", orderId, verified);
  return store.call<SandboxOrder>("get", orderId);
}

export type DepositCallback = {
  orderId: string;
  transactionKey: string;
  status: string;
  createdAt: string;
  secret: string;
  eventType: "DEPOSIT_CALLBACK" | "PAYMENT_STATUS_CHANGED";
};
export function parseDepositCallback(raw: unknown): DepositCallback {
  if (!raw || typeof raw !== "object") throw new SandboxError("invalid_callback");
  const envelope = raw as Record<string, unknown>;
  if (
    envelope.eventType &&
    envelope.eventType !== "PAYMENT_STATUS_CHANGED" &&
    envelope.eventType !== "DEPOSIT_CALLBACK"
  )
    throw new SandboxError("unsupported_callback");
  const nested =
    envelope.eventType === "PAYMENT_STATUS_CHANGED"
      ? (envelope.data as Record<string, unknown> | undefined)
      : undefined;
  const data: Record<string, unknown> = nested
    ? {
        ...nested,
        transactionKey: nested.lastTransactionKey,
        createdAt: envelope.createdAt,
        eventType: "PAYMENT_STATUS_CHANGED",
      }
    : { ...envelope, eventType: "DEPOSIT_CALLBACK" };
  if (
    !["orderId", "transactionKey", "status", "createdAt", "secret"].every(
      (key) =>
        typeof data[key] === "string" &&
        (data[key] as string).length > 0 &&
        (data[key] as string).length <= 500,
    )
  )
    throw new SandboxError("invalid_callback");
  if (!/^(sim|tst)_[a-f0-9-]{36}$/.test(String(data.orderId)))
    throw new SandboxError("invalid_test_order");
  return data as DepositCallback;
}

export async function receiveDepositCallback(
  store: SandboxStore,
  provider: SandboxProvider,
  raw: unknown,
) {
  const event = parseDepositCallback(raw);
  const order = await store.call<SandboxOrder>("get", event.orderId);
  if (order.environment !== provider.environment || !verifySecret(event.secret, order.secret_hash))
    throw new SandboxError("invalid_callback_verification");
  // Never persist callback secret/raw body. Transaction+type dedupes receptions;
  // the current GET result, not callback arrival order, decides financial state.
  const receipt = await store.call<{ id: string }>("receive", order.order_id, {
    fingerprint: digest(
      `${event.orderId}:${event.transactionKey}:${event.status}:${event.eventType}`,
    ),
    eventType: event.eventType,
    transactionKey: event.transactionKey,
  });
  await reconcileSandboxOrder(store, provider, order.order_id, receipt.id);
  return { accepted: true as const, durable: true as const };
}

export async function reconcileSandboxOrder(
  store: SandboxStore,
  provider: SandboxProvider,
  orderId: string,
  eventId?: string,
) {
  const claim = await store.call<{ order: SandboxOrder; token: string } | null>("claim", orderId, {
    eventId: eventId ?? null,
  });
  if (!claim) return { queued: true as const };
  try {
    if (claim.order.environment !== provider.environment)
      throw new SandboxError("environment_mismatch");
    const payment = await provider.lookup(claim.order);
    const verified = verifyPayment(claim.order, payment);
    const result = await store.call<{ changed: boolean; exception: string | null }>(
      "apply",
      orderId,
      {
        ...verified,
        token: claim.token,
        version: claim.order.version,
        eventId: eventId ?? null,
      },
    );
    return { queued: false as const, result };
  } catch (error) {
    // Error codes are deliberately bounded: provider error messages can contain
    // credentials or personal payload values. The durable event remains retryable.
    await store.call("fail", orderId, {
      token: claim.token,
      eventId: eventId ?? null,
      code: error instanceof SandboxError ? error.code : "provider_or_storage_unavailable",
    });
    return { queued: true as const };
  }
}

export async function recoverSandboxQueue(store: SandboxStore, provider: SandboxProvider) {
  const orders = await store.call<{ order_id: string }[]>("pending", null);
  for (const order of orders) await reconcileSandboxOrder(store, provider, order.order_id);
  return { inspected: orders.length };
}

export type SandboxCancellation = {
  request_id: string;
  order_id: string;
  amount: number;
  expected_balance: number;
  was_waiting: boolean;
  state: "prepared" | "requested" | "uncertain" | "succeeded";
  requested_at: string | null;
};
export interface SandboxCancelProvider extends SandboxProvider {
  cancellationBinding(order: SandboxOrder): string;
  cancel(order: SandboxOrder, attempt: SandboxCancellation): Promise<ProviderPayment>;
}
export async function cancelSandboxPayment(
  store: SandboxStore,
  provider: SandboxCancelProvider,
  orderId: string,
  requestId: string,
) {
  const order = await store.call<SandboxOrder>("get", orderId);
  if (provider.environment !== order.environment || order.environment !== "provider_test")
    throw new SandboxError("provider_test_cancel_only");
  const attempt = await store.call<SandboxCancellation>("cancel_get", orderId, { requestId });
  if (attempt.state === "succeeded") return { requestId, state: "succeeded" as const };
  // Validate destination configuration BEFORE reserving or sending a mutation.
  const binding = provider.cancellationBinding(order);
  const observed = verifyPayment(order, await provider.lookup(order));
  if (
    attempt.state === "prepared" &&
    (observed.balanceAmount !== attempt.expected_balance || attempt.amount > observed.balanceAmount)
  )
    throw new SandboxError("cancel_balance_changed_reconcile_required");
  const claimed = await store.call<{ acquired: boolean }>("cancel_claim", orderId, {
    requestId,
    binding,
  });
  if (!claimed.acquired) return { requestId, state: "uncertain" as const };
  try {
    // Same persisted request/body/key; GET above does not invent attribution from
    // amount alone. Official ordinary-payment cancelRequestId is always null.
    const response = await provider.cancel(order, attempt);
    const verified = verifyPayment(order, response);
    if (
      !["CANCELED", "PARTIAL_CANCELED"].includes(response.status) ||
      (response.approvedAt &&
        !response.cancels?.some(
          (c) =>
            c.transactionKey === response.lastTransactionKey &&
            c.cancelAmount === attempt.amount &&
            c.cancelStatus === "DONE",
        ))
    )
      throw new SandboxError("cancel_response_mismatch");
    await store.call("cancel_result", orderId, {
      requestId,
      state: "succeeded",
      transactionKey: verified.transactionKey,
    });
    // Never apply a cached POST response over a later provider state.
    await reconcileSandboxOrder(store, provider, orderId);
    return { requestId, state: "succeeded" as const };
  } catch {
    await store.call("cancel_result", orderId, { requestId, state: "uncertain" });
    return { requestId, state: "uncertain" as const };
  }
}
