import { beforeEach, describe, expect, it, vi } from "vitest";
const id = "11111111-1111-4111-8111-111111111111";
const m = vi.hoisted(() => ({
  user: "11111111-1111-4111-8111-111111111111",
  roles: [] as { role: string }[],
  counselors: [] as { id: string }[],
  permissions: [] as { permission: string }[],
  error: null as null | object,
  getUser: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  eq: vi.fn(),
  middleware: [] as unknown[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const b = {
      middleware: (items: unknown[]) => {
        m.middleware.push(...items);
        return b;
      },
      inputValidator: (v: typeof validate) => {
        validate = v;
        return b;
      },
      handler: (fn: (value: unknown) => unknown) => (input: { data: unknown }) =>
        fn({
          data: validate(input.data),
          context: {
            userId: m.user,
            supabase: { auth: { getUser: m.getUser }, from: m.from, rpc: m.rpc },
          },
        }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { caller: true },
}));
import { staffLoginDestinationFn } from "./staff-login.functions";
const call = (data: unknown = {}) =>
  Promise.resolve().then(() =>
    (
      staffLoginDestinationFn as unknown as (value: {
        data: unknown;
      }) => Promise<{ actorId: string; destination: string }>
    )({ data }),
  );
beforeEach(() => {
  m.roles = [];
  m.counselors = [];
  m.permissions = [];
  m.error = null;
  m.eq.mockReset();
  m.getUser.mockReset().mockResolvedValue({ data: { user: { id } }, error: null });
  m.from.mockReset().mockImplementation((table: string) => {
    const b = {
      select: () => b,
      eq: (key: string, value: string) => {
        m.eq(key, value);
        return b;
      },
      limit: () => b,
      then: (resolve: (r: unknown) => void) =>
        resolve({ data: table === "user_roles" ? m.roles : m.counselors, error: m.error }),
    };
    return b;
  });
  m.rpc.mockReset().mockImplementation(async () => ({ data: m.permissions, error: m.error }));
});
describe("staff destination caller boundary", () => {
  it("checks fresh Auth and current DB role, owned counselor, and permission mapping", async () => {
    expect(await call()).toEqual({ actorId: id, destination: "/mypage" });
    expect(m.eq.mock.calls).toEqual([
      ["user_id", id],
      ["user_id", id],
    ]);
    expect(m.rpc).toHaveBeenCalledWith("my_permissions");
    expect(m.middleware).toHaveLength(1);
    m.roles = [{ role: "ops_viewer" }];
    expect((await call()).destination).toBe("/mypage");
    m.permissions = [{ permission: "ops.view" }];
    expect((await call()).destination).toBe("/ops/dashboard");
    m.roles = [{ role: "admin" }];
    expect((await call()).destination).toBe("/admin");
    m.roles = [];
    m.permissions = [];
    m.counselors = [{ id }];
    expect((await call()).destination).toBe("/counselor-dashboard");
  });
  it("rejects injected roles/actors and unverified identities before any role query", async () => {
    await expect(call({ redirectTo: "/admin", role: "admin" })).rejects.toThrow();
    await expect(call({ userId: id })).rejects.toThrow();
    expect(m.from).not.toHaveBeenCalled();
    m.getUser.mockResolvedValue({ data: { user: { id: "other" } }, error: null });
    await expect(call()).rejects.toThrow("다시 로그인");
    expect(m.from).not.toHaveBeenCalled();
  });
  it("does not turn a failed role lookup into a successful fallback or leak DB diagnostics", async () => {
    m.error = { message: "private role row secret" };
    await expect(call()).rejects.toThrow("계정 권한을 확인하지 못했어요");
    await expect(call()).rejects.not.toThrow("secret");
  });
});
