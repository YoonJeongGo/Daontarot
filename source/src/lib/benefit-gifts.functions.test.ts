import { afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  header: vi.fn(),
  auth: {},
  actor: "10000000-0000-4000-8000-000000000001",
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let parse = (x: unknown) => x;
    const chain = {
      middleware: (list: unknown[]) => {
        expect(list).toEqual([mock.auth]);
        return chain;
      },
      inputValidator: (f: typeof parse) => {
        parse = f;
        return chain;
      },
      handler: (h: (o: unknown) => unknown) => (input: { data: unknown }) =>
        h({
          data: parse(input.data),
          context: { userId: mock.actor, supabase: { rpc: mock.rpc } },
        }),
    };
    return chain;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mock.header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: mock.auth }));
import { giftDashboardFn, giftSendFn, giftRespondFn } from "./benefit-gifts.functions";
const other = "10000000-0000-4000-8000-000000000002";
afterEach(() => vi.clearAllMocks());
describe("caller bound gift operations", () => {
  it("accepts existing caller-scoped inputs and marks the private dashboard non-cacheable", async () => {
    mock.rpc.mockResolvedValue({ data: { total: 0 }, error: null });
    await giftDashboardFn({ data: { scope: "sent", page: 3 } });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("benefit_gift_dashboard", {
      _scope: "sent",
      _page: 3,
    });
    expect(mock.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(mock.header).toHaveBeenCalledWith("Vary", "Authorization");
  });
  it("stops mismatched account lookups and actions before the DB and passes only business parameters after a matching retry", async () => {
    const action = { id: other, action: "accept" as const, expectedRevision: 2, requestId: other };
    for (const caller of [
      () => giftDashboardFn({ data: { scope: "received", page: 1, expectedActorId: other } }),
      () => giftRespondFn({ data: { ...action, expectedActorId: other } }),
      () =>
        giftSendFn({
          data: {
            couponId: other,
            recipientId: mock.actor,
            requestId: other,
            expectedRevision: 1,
            expectedActorId: other,
          },
        }),
    ])
      await expect(
        Promise.resolve().then(async () => {
          await caller();
        }),
      ).rejects.toThrow("계정이 변경됐어요");
    expect(mock.rpc).not.toHaveBeenCalled();
    mock.rpc.mockResolvedValue({ data: { status: "accepted" }, error: null });
    await giftRespondFn({ data: { ...action, expectedActorId: mock.actor } });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("benefit_gift_respond", {
      _id: other,
      _action: "accept",
      _expected_revision: 2,
      _request_id: other,
    });
  });
});
