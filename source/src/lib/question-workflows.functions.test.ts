import { beforeEach, describe, expect, it, vi } from "vitest";
import { qwfCreateSchema } from "./question-workflows";
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  middleware: [] as unknown[],
  methods: [] as string[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: ({ method }: { method: string }) => {
    m.methods.push(method);
    let validator: (d: unknown) => unknown;
    const b = {
      middleware: (items: unknown[]) => {
        m.middleware.push(...items);
        return b;
      },
      inputValidator: (fn: (d: unknown) => unknown) => {
        validator = fn;
        return b;
      },
      handler: (fn: (v: unknown) => unknown) => (o: { data: unknown }) =>
        fn({ data: validator(o.data), context: { supabase: { rpc: m.rpc } } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { authenticated: true },
}));
import * as api from "./question-workflows.functions";
const id = "12345678-1234-4000-8000-123456789abc";
const draft = {
  ticketId: id,
  counselorId: id,
  title: "질문 제목",
  body: "질문 내용",
  kind: "text",
  options: [],
  requestId: id,
};
const call = (fn: unknown, data: unknown) =>
  Promise.resolve().then(() => (fn as (v: unknown) => unknown)({ data }));
beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue({ data: { actorId: id, items: [] }, error: null });
});
describe("private question server boundary", () => {
  it("requires the caller on every endpoint and uses POST for deadline reconciliation", async () => {
    expect(m.middleware).toHaveLength(7);
    expect(m.methods[0]).toBe("POST");
    await call(api.qwfDashboardFn, { page: 1 });
    expect(m.rpc).toHaveBeenCalledWith("qwf_dashboard", { _page: 1 });
  });
  it("maps the validated request without accepting caller identities, price or client entitlement amounts", async () => {
    await call(api.qwfCreateFn, draft);
    expect(m.rpc).toHaveBeenCalledWith(
      "qwf_create",
      expect.objectContaining({ _ticket_id: id, _kind: "text", _body: "질문 내용" }),
    );
    for (const extra of [
      { ownerId: id },
      { amount: 100 },
      { state: "consumed" },
      { isAdmin: true },
    ])
      await expect(call(api.qwfCreateFn, { ...draft, ...extra })).rejects.toThrow();
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it("reuses free question input rules while keeping the workflow endpoint separate", () => {
    for (const patch of [
      { kind: "text", options: ["x"] },
      { kind: "choice", options: ["a", " A "] },
      { kind: "choice", options: ["a"] },
      { body: "x".repeat(5001) },
    ])
      expect(qwfCreateSchema.safeParse({ ...draft, ...patch }).success).toBe(false);
    expect(
      qwfCreateSchema.safeParse({ ...draft, kind: "choice", options: ["A", "B"] }).success,
    ).toBe(true);
  });
  it("requires audit reasons and never returns raw SQL error details", async () => {
    await expect(call(api.qwfInspectFn, { id, reason: "짧음", requestId: id })).rejects.toThrow();
    m.rpc.mockResolvedValue({ data: null, error: { message: "QWF_STALE private body secret" } });
    await expect(
      call(api.qwfActionFn, {
        id,
        action: "close",
        expectedRevision: 1,
        body: "",
        choice: null,
        reason: "",
        requestId: id,
      }),
    ).rejects.toThrow("내용이 변경됐어요");
  });
});
