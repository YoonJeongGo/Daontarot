import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getUser: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: m.getSession, getUser: m.getUser, onAuthStateChange: m.subscribe },
  },
}));
import { usePasswordSession } from "./use-password-session";
let listener: (event: string, session: { user: { id: string } } | null) => void;
beforeEach(() => {
  m.unsubscribe.mockReset();
  m.subscribe.mockReset().mockImplementation((fn) => {
    listener = fn;
    return { data: { subscription: { unsubscribe: m.unsubscribe } } };
  });
  m.getSession.mockReset().mockResolvedValue({ data: { session: null }, error: null });
  m.getUser.mockReset().mockResolvedValue({ data: { user: { id: "owner" } }, error: null });
});
describe("password form session initialization", () => {
  it("finishes a missing session as invalid without identity queries", async () => {
    const h = renderHook(() => usePasswordSession());
    await waitFor(() => expect(h.result.current.status).toBe("invalid"));
    expect(m.getUser).not.toHaveBeenCalled();
  });
  it.each(["returned", "rejected"])(
    "makes a %s lookup failure retryable instead of spinning or leaking diagnostics",
    async (mode) => {
      if (mode === "returned")
        m.getSession.mockResolvedValue({
          data: { session: null },
          error: { message: "private connection" },
        });
      else m.getSession.mockRejectedValue(new Error("private connection"));
      const h = renderHook(() => usePasswordSession());
      await waitFor(() => expect(h.result.current.status).toBe("unavailable"));
      m.getSession.mockResolvedValue({ data: { session: { user: { id: "owner" } } }, error: null });
      act(() => h.result.current.retry());
      await waitFor(() => expect(h.result.current.status).toBe("ready"));
      expect(h.result.current.recovery).toBe(false);
    },
  );
  it("uses fresh identity for the existing own-password flow and the separate recovery event", async () => {
    m.getSession.mockResolvedValue({ data: { session: { user: { id: "owner" } } }, error: null });
    const h = renderHook(() => usePasswordSession());
    await waitFor(() => expect(h.result.current.status).toBe("ready"));
    expect(h.result.current.recovery).toBe(false);
    act(() => listener("PASSWORD_RECOVERY", { user: { id: "owner" } }));
    expect(h.result.current.status).toBe("checking");
    await waitFor(() => expect(h.result.current.status).toBe("ready"));
    expect(h.result.current.recovery).toBe(true);
  });
  it("does not resurrect an initial session after sign-out", async () => {
    let resolve!: (value: unknown) => void;
    m.getSession.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const h = renderHook(() => usePasswordSession());
    act(() => listener("SIGNED_OUT", null));
    await act(async () => resolve({ data: { session: { user: { id: "owner" } } }, error: null }));
    expect(h.result.current.status).toBe("invalid");
    expect(m.getUser).not.toHaveBeenCalled();
  });
  it("ignores a stale verification when the account changes and rejects mismatched identity", async () => {
    let finish!: (value: unknown) => void;
    m.getSession.mockResolvedValue({ data: { session: { user: { id: "owner" } } }, error: null });
    m.getUser.mockReturnValueOnce(
      new Promise((r) => {
        finish = r;
      }),
    );
    const h = renderHook(() => usePasswordSession());
    await waitFor(() => expect(m.getUser).toHaveBeenCalledTimes(1));
    m.getUser.mockResolvedValue({ data: { user: { id: "new-owner" } }, error: null });
    act(() => listener("SIGNED_IN", { user: { id: "new-owner" } }));
    await waitFor(() => expect(h.result.current.ownerId).toBe("new-owner"));
    await act(async () => finish({ data: { user: { id: "owner" } }, error: null }));
    await waitFor(() => expect(h.result.current.status).toBe("ready"));
    expect(h.result.current.ownerId).toBe("new-owner");
    expect(h.result.current.isCurrent("owner")).toBe(false);
    m.getUser.mockResolvedValue({ data: { user: { id: "different" } }, error: null });
    act(() => listener("SIGNED_IN", { user: { id: "new-owner" } }));
    await waitFor(() => expect(h.result.current.status).toBe("invalid"));
  });
  it("unsubscribes and ignores late initialization after unmount", async () => {
    let resolve!: (value: unknown) => void;
    m.getSession.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const h = renderHook(() => usePasswordSession());
    h.unmount();
    await act(async () => resolve({ data: { session: { user: { id: "owner" } } }, error: null }));
    expect(m.unsubscribe).toHaveBeenCalledTimes(1);
    expect(m.getUser).not.toHaveBeenCalled();
  });
  it("does not accept a session over an explicit invalid-link result", async () => {
    const h = renderHook(() => usePasswordSession("expired"));
    expect(h.result.current.status).toBe("expired");
    expect(m.getSession).not.toHaveBeenCalled();
  });
  it("bounds a stalled connection and ignores its later response", async () => {
    vi.useFakeTimers();
    try {
      let resolve!: (value: unknown) => void;
      m.getSession.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );
      const h = renderHook(() => usePasswordSession());
      await act(async () => vi.advanceTimersByTimeAsync(15001));
      expect(h.result.current.status).toBe("unavailable");
      await act(async () => resolve({ data: { session: { user: { id: "owner" } } }, error: null }));
      expect(h.result.current.status).toBe("unavailable");
      h.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
