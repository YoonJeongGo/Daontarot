import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type SandboxOrderView = {
  order_id: string;
  booking_id: string;
  environment: "simulation" | "provider_test";
  provider: string;
  expected_amount: number;
  currency: string;
  issue_state: string;
  provider_status: string | null;
  balance_amount: number | null;
  refund_status?: string | null;
  pending_cancellation?: { request_id: string; amount: number; state: string } | null;
  account_label: string | null;
  exception_code: string | null;
  last_received_at: string | null;
  last_verified_at: string | null;
  last_processed_at: string | null;
  last_checked_at: string | null;
  last_error_code: string | null;
  booking_status: string;
  payment_status: string;
  confirmation_basis: string;
  history: {
    action: string;
    detail: Record<string, string | number | boolean | null>;
    created_at: string;
  }[];
};
export type SandboxStatus = {
  enabled: boolean;
  mode: "simulation" | "provider_test" | null;
  reason: string | null;
  orders: SandboxOrderView[];
};
export const SANDBOX_SCENARIOS = [
  "deposit",
  "partial_cancel",
  "cancel",
  "deposit_error",
  "provider_failure",
  "db_failure",
  "missing_webhook",
  "clear_faults",
] as const;
export type SandboxScenario = (typeof SANDBOX_SCENARIOS)[number];
const orderInput = (raw: unknown) => {
  const orderId = (raw as { orderId?: unknown })?.orderId;
  if (typeof orderId !== "string" || !/^(sim|tst)_[a-f0-9-]{36}$/.test(orderId))
    throw new Error("유효하지 않은 테스트 주문입니다");
  return { orderId };
};

export const sandboxStatusFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SandboxStatus> => {
    const { sandboxRuntime, callerSandboxRpc } = await import("@/server/payment-sandbox-runtime");
    try {
      const { config } = await sandboxRuntime();
      const orders = await callerSandboxRpc<SandboxOrderView[]>(
        context.supabase,
        "payment_sandbox_access",
        { _action: "list", _order_id: null },
      );
      return { enabled: true, mode: config.environment, reason: null, orders };
    } catch {
      return {
        enabled: false,
        mode: null,
        reason:
          "격리 DB·합성 계정·테스트 설정 확인이 필요합니다. 운영 결제로 자동 연결되지 않습니다.",
        orders: [],
      };
    }
  });

export const sandboxCreateOrderFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const bookingId = (raw as { bookingId?: unknown })?.bookingId;
    if (typeof bookingId !== "string" || !/^[0-9a-f-]{36}$/.test(bookingId))
      throw new Error("유효하지 않은 테스트 예약입니다");
    return { bookingId };
  })
  .handler(async ({ data, context }) => {
    const { sandboxRuntime, callerSandboxRpc } = await import("@/server/payment-sandbox-runtime");
    const { issueSandboxOrder, reconcileSandboxOrder } =
      await import("@/server/payment-sandbox-core");
    const { store, provider } = await sandboxRuntime();
    const order = await callerSandboxRpc<{ order_id: string }>(
      context.supabase,
      "payment_sandbox_begin",
      { _booking_id: data.bookingId },
    );
    await issueSandboxOrder(store, provider, order.order_id);
    await reconcileSandboxOrder(store, provider, order.order_id);
    return { orderId: order.order_id };
  });

export const sandboxReconcileFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(orderInput)
  .handler(async ({ data, context }) => {
    const { sandboxRuntime, callerSandboxRpc } = await import("@/server/payment-sandbox-runtime");
    const { reconcileSandboxOrder } = await import("@/server/payment-sandbox-core");
    const { store, provider } = await sandboxRuntime();
    await callerSandboxRpc(context.supabase, "payment_sandbox_access", {
      _action: "reconcile",
      _order_id: data.orderId,
    });
    return reconcileSandboxOrder(store, provider, data.orderId);
  });

export const sandboxSimulateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const { orderId } = orderInput(raw);
    const { scenario, amount } = raw as { scenario: SandboxScenario; amount?: number };
    if (
      !SANDBOX_SCENARIOS.includes(scenario) ||
      (amount !== undefined && (!Number.isSafeInteger(amount) || amount <= 0))
    )
      throw new Error("유효하지 않은 모의 시나리오입니다");
    return { orderId, scenario, amount };
  })
  .handler(async ({ data, context }) => {
    const { sandboxRuntime, callerSandboxRpc } = await import("@/server/payment-sandbox-runtime");
    const { receiveDepositCallback } = await import("@/server/payment-sandbox-core");
    const { config, store, provider } = await sandboxRuntime();
    if (config.environment !== "simulation")
      throw new Error("로컬 모의 환경에서만 실행할 수 있습니다");
    await callerSandboxRpc(context.supabase, "payment_sandbox_access", {
      _action: "simulate",
      _order_id: data.orderId,
    });
    const event = await store.call("sim_inject", data.orderId, {
      scenario: data.scenario,
      amount: data.amount,
    });
    if (data.scenario !== "missing_webhook") await receiveDepositCallback(store, provider, event);
    return { simulated: true, providerVerified: false };
  });

export const sandboxCancelFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const { orderId } = orderInput(raw);
    const { requestId, amount } = raw as { requestId?: string; amount?: number };
    if (
      !requestId ||
      !/^[0-9a-f-]{36}$/.test(requestId) ||
      !Number.isSafeInteger(amount) ||
      Number(amount) <= 0
    )
      throw new Error("유효하지 않은 테스트 취소 요청입니다");
    return { orderId, requestId, amount: Number(amount) };
  })
  .handler(async ({ data, context }) => {
    const { sandboxRuntime, callerSandboxRpc } = await import("@/server/payment-sandbox-runtime");
    const { cancelSandboxPayment, SandboxError } = await import("@/server/payment-sandbox-core");
    const { TossTestProvider } = await import("@/server/payment-sandbox-provider");
    const { store, provider } = await sandboxRuntime();
    if (!(provider instanceof TossTestProvider))
      throw new Error("결제사 테스트 환경에서만 사용할 수 있습니다");
    await callerSandboxRpc(context.supabase, "payment_sandbox_cancel_begin", {
      _order_id: data.orderId,
      _request_id: data.requestId,
      _amount: data.amount,
    });
    try {
      return await cancelSandboxPayment(store, provider, data.orderId, data.requestId);
    } catch (error) {
      if (
        error instanceof SandboxError &&
        error.code === "verified_synthetic_refund_destination_required"
      ) {
        return {
          requestId: data.requestId,
          state: "blocked" as const,
          reason: "verified_synthetic_refund_destination_required",
        };
      }
      throw error;
    }
  });
