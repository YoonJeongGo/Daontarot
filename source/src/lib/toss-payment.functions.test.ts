// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware() {
      return this;
    },
    inputValidator() {
      return this;
    },
    handler(fn: () => Promise<unknown>) {
      return fn;
    },
  }),
}));
import { prepareTossPaymentFn, confirmTossPaymentFn } from "./toss-payment.functions";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe("archived Toss charge endpoints", () => {
  it("rejects prepare and confirm before any fetch even if a live key is present", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    vi.stubEnv("TOSS_SECRET_KEY", "live_sk_synthetic_never_sent");
    await expect(
      prepareTossPaymentFn({ data: { bookingId: "30000000-0000-4000-8000-000000000001" } }),
    ).rejects.toThrow(/비활성/);
    await expect(
      confirmTossPaymentFn({
        data: { orderId: "old-order", paymentKey: "old-key", amount: 50000 },
      }),
    ).rejects.toThrow(/비활성/);
    expect(request).not.toHaveBeenCalled();
  });
});
