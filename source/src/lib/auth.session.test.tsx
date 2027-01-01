import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: mocks.getSession, onAuthStateChange: mocks.subscribe } },
}));
import { AuthProvider } from "./auth-provider";
import { useAuth } from "./auth";

let listener: (event: string, session: Session | null) => void;
let resolveSession: (value: { data: { session: Session | null } }) => void;
let rejectSession: (reason: Error) => void;
const session = (id: string) => ({ user: { id } }) as Session;
function Probe() {
  const auth = useAuth() as ReturnType<typeof useAuth> & { error?: string | null };
  return (
    <div>
      {auth.loading ? "loading" : (auth.user?.id ?? "guest")}
      {auth.error ? (
        <>
          <span role="alert">{auth.error}</span>
          <button onClick={auth.retryConnection}>다시 연결</button>
        </>
      ) : null}
    </div>
  );
}
beforeEach(() => {
  mocks.subscribe.mockImplementation((callback) => {
    listener = callback;
    return { data: { subscription: { unsubscribe: mocks.unsubscribe } } };
  });
  mocks.getSession.mockReturnValue(
    new Promise((resolve, reject) => {
      resolveSession = resolve;
      rejectSession = reject;
    }),
  );
});

describe("T06 local AuthProvider session initialization", () => {
  it("retries a failed initialization and ignores the superseded subscription", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    const oldListener = listener;
    await act(async () => rejectSession(new Error("offline")));
    mocks.getSession.mockResolvedValue({
      data: { session: session("recovered-user") },
      error: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "다시 연결" }));
    expect(await screen.findByText("recovered-user")).toBeVisible();
    await act(async () => oldListener("SIGNED_IN", session("old-user")));
    expect(screen.getByText("recovered-user")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("preserves a newer sign-in when an older initial session resolves late", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => {
      listener("SIGNED_IN", session("new-user"));
    });
    await act(async () => {
      resolveSession({ data: { session: session("old-user") } });
    });
    expect(screen.getByText("new-user")).toBeInTheDocument();
    expect(screen.queryByText("old-user")).not.toBeInTheDocument();
  });
  it("does not resurrect a signed-out session when initialization resolves late", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => {
      listener("SIGNED_OUT", null);
    });
    await act(async () => {
      resolveSession({ data: { session: session("old-user") } });
    });
    expect(screen.getByText("guest")).toBeInTheDocument();
  });
  it("hydrates the existing session and unsubscribes on unmount", async () => {
    const view = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => {
      resolveSession({ data: { session: session("existing-user") } });
    });
    expect(screen.getByText("existing-user")).toBeInTheDocument();
    view.unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });
  it("finishes loading and reports a rejected initialization without exposing its private error", async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => {
      rejectSession(new Error("SYNTHETIC-PRIVATE-CONNECTION-ERROR"));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "로그인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.",
    );
    expect(screen.queryByText("loading")).not.toBeInTheDocument();
    expect(screen.queryByText(/SYNTHETIC-PRIVATE/)).not.toBeInTheDocument();
  });
  it("renders public children with an explicit auth error when backend configuration throws synchronously", () => {
    mocks.subscribe.mockImplementation(() => {
      throw new Error("SYNTHETIC-PRIVATE-CONFIG-ERROR");
    });
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "로그인에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.",
    );
    expect(screen.queryByText("loading")).not.toBeInTheDocument();
    expect(screen.queryByText(/SYNTHETIC-PRIVATE/)).not.toBeInTheDocument();
  });
});
