import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  publicRpc: vi.fn(),
  methods: [] as string[],
  middleware: [] as unknown[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: ({ method }: { method: string }) => {
    m.methods.push(method);
    let validator = (d: unknown) => d;
    const b = {
      middleware: (items: unknown[]) => {
        m.middleware.push(...items);
        return b;
      },
      inputValidator: (v: (d: unknown) => unknown) => {
        validator = v;
        return b;
      },
      handler: (f: (o: unknown) => unknown) => (o?: { data: unknown }) =>
        f({ data: validator(o?.data), context: { supabase: { rpc: m.rpc } } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { caller: true },
}));
vi.mock("@/server/public-supabase", () => ({ publicSupabase: () => ({ rpc: m.publicRpc }) }));
import * as api from "./question-recruitment.functions";
const id = "12345678-1234-4000-8000-123456789abc";
const call = (fn: unknown, data?: unknown) =>
  Promise.resolve().then(() => (fn as (o: { data: unknown }) => unknown)({ data }));
beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue({ data: { id }, error: null });
  m.publicRpc.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
});
describe("public projection and authenticated recruitment boundary", () => {
  it("keeps public GET read-only; explicit signed POST reconciles before listing", async () => {
    await call(api.qwrListFn, {});
    expect(m.publicRpc).toHaveBeenCalledWith(
      "qwr_list",
      expect.objectContaining({ _scope: "public" }),
    );
    expect(m.rpc).not.toHaveBeenCalled();
    await call(api.qwrSignedListFn, {});
    expect(m.rpc.mock.calls.map((c) => c[0])).toEqual(["qwr_refresh", "qwr_list"]);
    expect(m.middleware).toHaveLength(8);
  });
  it("sends current caller data without owner/amount overrides", async () => {
    const p = {
      id,
      action: "join",
      expectedRevision: 2,
      counselorId: id,
      body: "",
      choice: null,
      reason: "",
      requestId: id,
    };
    await call(api.qwrActionFn, p);
    expect(m.rpc).toHaveBeenCalledWith("qwr_action", {
      _id: id,
      _action: "join",
      _expected_revision: 2,
      _counselor_id: id,
      _body: "",
      _choice: null,
      _reason: "",
      _request_id: id,
    });
    await expect(call(api.qwrActionFn, { ...p, isAdmin: true })).rejects.toThrow();
  });
  it("returns a safe domain failure and does not leak database diagnostics", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "QWF_FULL" } });
    await expect(
      call(api.qwrActionFn, {
        id,
        action: "join",
        expectedRevision: 1,
        counselorId: id,
        body: "",
        choice: null,
        reason: "",
        requestId: id,
      }),
    ).rejects.toThrow("모집 인원이 찼어요.");
  });
});
