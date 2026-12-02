import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "admin-A" } as { id: string } | null,
  getUser: vi.fn(),
  role: vi.fn(),
  rpc: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: state.user, loading: false }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: state.getUser, signOut: state.signOut },
    from: () => {
      const b = { select: () => b, eq: () => b, maybeSingle: state.role };
      return b;
    },
    rpc: state.rpc,
  },
}));
import { useAdminAccess } from "./use-admin-access";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.user = { id: "admin-A" };
  state.getUser.mockImplementation(async () => ({ data: { user: state.user }, error: null }));
  state.role.mockResolvedValue({ data: { role: "admin" }, error: null });
  state.rpc.mockResolvedValue({ data: [{ permission: "ops.view" }], error: null });
});
describe("administrator access is bound to the verified account", () => {
  it("denies private access on a temporary verification failure and retries without signing out", async () => {
    state.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 503 } });
    const hook = renderHook(() => useAdminAccess());
    await waitFor(() => expect(hook.result.current.verificationFailed).toBe(true));
    expect(hook.result.current.isAdmin).toBe(false);
    expect(hook.result.current.can("ops.view")).toBe(false);
    expect(state.signOut).not.toHaveBeenCalled();
    await act(async () => {
      await hook.result.current.reload();
    });
    expect(hook.result.current.isAdmin).toBe(true);
    expect(hook.result.current.verificationFailed).toBe(false);
  });
  it("does not expose previous permissions while the next account is unresolved", async () => {
    const next = deferred<{ data: { user: { id: string } }; error: null }>();
    const hook = renderHook(() => useAdminAccess());
    await waitFor(() => expect(hook.result.current.isAdmin).toBe(true));
    state.user = { id: "customer-B" };
    state.getUser.mockReturnValue(next.promise);
    hook.rerender();
    expect(hook.result.current.isAdmin).toBe(false);
    expect(hook.result.current.sessionVerified).toBe(false);
    expect(hook.result.current.can("ops.view")).toBe(false);
    state.role.mockResolvedValue({ data: null, error: null });
    state.rpc.mockResolvedValue({ data: [], error: null });
    await act(async () => {
      next.resolve({ data: { user: state.user! }, error: null });
    });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.isAdmin).toBe(false);
  });
  it("ignores an old account's failed verification instead of signing out the new account", async () => {
    const old = deferred<{ data: { user: null }; error: { message: string } }>();
    state.getUser.mockReturnValueOnce(old.promise);
    const hook = renderHook(() => useAdminAccess());
    state.user = { id: "admin-B" };
    hook.rerender();
    await waitFor(() => expect(hook.result.current.isAdmin).toBe(true));
    await act(async () => {
      old.resolve({ data: { user: null }, error: { message: "expired A" } });
    });
    expect(state.signOut).not.toHaveBeenCalled();
    expect(hook.result.current.isAdmin).toBe(true);
    expect(hook.result.current.userId).toBe("admin-B");
  });
  it("keeps the same account's resolved access across a token object refresh", async () => {
    const hook = renderHook(() => useAdminAccess());
    await waitFor(() => expect(hook.result.current.isAdmin).toBe(true));
    const calls = state.getUser.mock.calls.length;
    state.user = { id: "admin-A" };
    hook.rerender();
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.isAdmin).toBe(true);
    expect(state.getUser).toHaveBeenCalledTimes(calls);
  });
});
