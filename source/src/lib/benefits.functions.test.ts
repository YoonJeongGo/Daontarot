import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  header: vi.fn(),
  auth: {},
  actor: "10000000-0000-4000-8000-000000000001",
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown): unknown => value;
    const builder = {
      middleware: (middleware: unknown[]) => {
        expect(middleware).toEqual([mocks.auth]);
        return builder;
      },
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (options: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: mocks.actor, supabase: { rpc: mocks.rpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: mocks.auth }));
import {
  benefitDashboardFn,
  benefitAdminDashboardFn,
  benefitPointHistoryFn,
} from "./benefits.functions";

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.header.mockReset();
});

describe("private benefit dashboard responses", () => {
  it.each([
    [benefitDashboardFn, "benefit_dashboard"],
    [benefitAdminDashboardFn, "benefit_admin_dashboard"],
  ] as const)("marks %s private and preserves the authenticated RPC result", async (read, rpc) => {
    const data = { available: true, testMode: true, coupons: [{ id: "owned-coupon" }] };
    mocks.rpc.mockResolvedValue({ data, error: null });
    expect(await read({ data: { page: 2 } })).toBe(data);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(rpc, { _page: 2 });
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(mocks.header).toHaveBeenCalledWith("Vary", "Authorization");
  });

  it("rejects a client-selected owner before invoking the caller RPC", async () => {
    await expect(
      Promise.resolve().then(() =>
        benefitDashboardFn({ data: { page: 1, ownerId: "other-user" } as { page: number } }),
      ),
    ).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("compares the requested account with the verified caller before reading any point history", async () => {
    const target = "10000000-0000-4000-8000-000000000002";
    const request = { data: { page: 2, expectedActorId: target } };
    await expect(Promise.resolve().then(() => benefitPointHistoryFn(request))).rejects.toThrow(
      "계정이 변경됐어요",
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
    const original = mocks.actor;
    try {
      mocks.actor = target;
      const data = { available: true, balance: 7, events: [], total: 0, page: 2, size: 20 };
      mocks.rpc.mockResolvedValue({ data, error: null });
      expect(await benefitPointHistoryFn(request)).toEqual(data);
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("benefit_point_history", { _page: 2 });
      expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
      expect(mocks.header).toHaveBeenCalledWith("Vary", "Authorization");
    } finally {
      mocks.actor = original;
    }
  });

  it("keeps a rejected wallet private and reports a permission error", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "SUPPORT_FORBIDDEN" } });
    await expect(benefitDashboardFn({ data: { page: 1 } })).rejects.toThrow("접근 권한이 없어요.");
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  });
});
