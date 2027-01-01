import { act, render, screen, waitFor } from "@testing-library/react";
import { AuthError, createClient, type Session } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { passwordLoginFetch, passwordLoginStorage } from "./password-login-attempt";

const currentClient = vi.hoisted(() => ({
  auth: null as ReturnType<typeof createClient>["auth"] | null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    get auth() {
      if (!currentClient.auth) throw Error("synthetic test client not ready");
      return currentClient.auth;
    },
  },
}));
vi.mock("@/lib/presence-lifecycle", () => ({ stopCurrentTarotistPresence: vi.fn() }));
import { AuthProvider } from "./auth-provider";
import { useAuth } from "./auth";

let latestAuth: ReturnType<typeof useAuth>;
function Probe() {
  const auth = useAuth();
  latestAuth = auth;
  return (
    <output data-testid="current-account">
      {auth.loading ? "loading" : (auth.user?.id ?? "guest")}
    </output>
  );
}
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const accountA = "10000000-0000-4000-8000-000000000001";
const accountB = "10000000-0000-4000-8000-000000000002";
const encode = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
function syntheticSession(id: string) {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  return {
    // Synthetic local SDK input only. These bytes are not signed or sent to Auth.
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: id, exp: expiresAt, aud: "authenticated" })}.c3ludGhldGlj`,
    refresh_token: `synthetic-refresh-${id}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user: {
      id,
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-01-01T00:00:00.000Z",
    },
  } satisfies Session;
}
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
let serial = 0;
function fixture(
  heldPasswordResponse?: ReturnType<typeof deferred<Response>>,
  seedAccount?: "a" | "b",
) {
  const a = syntheticSession(accountA),
    b = syntheticSession(accountB);
  const values = new Map<string, string>();
  const passwordStarted = deferred<void>();
  const storageKey = `synthetic-auth-provider-cancel-${++serial}`;
  if (seedAccount) values.set(storageKey, JSON.stringify(seedAccount === "a" ? a : b));
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.origin !== "http://127.0.0.1:54321")
      throw Error("Unexpected synthetic transport origin");
    if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "password") {
      const body = JSON.parse(String(init?.body)) as { email: string };
      if (body.email === "a@example.invalid") {
        passwordStarted.resolve();
        return heldPasswordResponse ? heldPasswordResponse.promise : json(a);
      }
      if (body.email === "b@example.invalid") return json(b);
      if (body.email === "invalid@example.invalid")
        return new Response(
          JSON.stringify({ code: "invalid_credentials", msg: "Invalid login credentials" }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
    }
    if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "refresh_token")
      return json(b);
    if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    if (
      url.pathname === "/auth/v1/user" &&
      new Headers(init?.headers).get("authorization") === `Bearer ${b.access_token}`
    )
      return json(b.user);
    throw Error("Unexpected synthetic transport request");
  });
  const client = createClient("http://127.0.0.1:54321", "synthetic-public-key", {
    global: { fetch: passwordLoginFetch("http://127.0.0.1:54321", transport) },
    auth: {
      storage: passwordLoginStorage(storage),
      storageKey,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  currentClient.auth = client.auth;
  const storedAccount = () => {
    const raw = values.get(storageKey);
    return raw ? (JSON.parse(raw) as Session).user.id : null;
  };
  return { client, a, b, transport, storedAccount, passwordStarted, values, storageKey };
}
afterEach(() => {
  vi.restoreAllMocks();
});

describe("actual SDK and AuthProvider with offline synthetic responses", () => {
  it("retains an existing session on failed password login and accepts the SDK refresh event", async () => {
    const f = fixture(undefined, "b");
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent(accountB));
    expect(f.transport).not.toHaveBeenCalled();
    const events: string[] = [];
    const subscription = f.client.auth.onAuthStateChange((event) => {
      events.push(event);
    });
    await act(async () => {
      expect(await latestAuth.signIn("invalid@example.invalid", "synthetic-password")).toEqual({
        error: "Invalid login credentials",
      });
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
    expect(f.storedAccount()).toBe(accountB);
    await act(async () => {
      expect((await f.client.auth.refreshSession()).error).toBeNull();
    });
    expect(events).toContain("TOKEN_REFRESHED");
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
    expect(f.storedAccount()).toBe(accountB);
    expect(f.transport).toHaveBeenCalledTimes(2);
    subscription.data.subscription.unsubscribe();
  });

  it("signout clears an accepted session and cancels a pending replacement without resurrection", async () => {
    const held = deferred<Response>(),
      f = fixture(held, "b");
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent(accountB));
    let pending!: Promise<{ error: string | null }>;
    act(() => {
      pending = latestAuth.signIn("a@example.invalid", "synthetic-password");
    });
    await f.passwordStarted.promise;
    await act(async () => {
      await latestAuth.signOut();
      expect(await pending).toEqual({ error: expect.any(String) });
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent("guest");
    expect(f.storedAccount()).toBeNull();
    await act(async () => {
      held.resolve(json(f.a));
      await Promise.resolve();
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent("guest");
    expect(f.storedAccount()).toBeNull();
    expect(f.transport).toHaveBeenCalledTimes(2);
  });

  it("keeps the signed-in view and reports failure when logout was not accepted", async () => {
    const f = fixture(deferred<Response>(), "b");
    vi.spyOn(f.client.auth, "signOut").mockResolvedValueOnce({
      error: new AuthError("unavailable"),
    });
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent(accountB));
    await expect(latestAuth.signOut()).rejects.toThrow("로그아웃을 확인하지 못했어요");
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
  });

  it("keeps the account received through the SDK broadcast handler while cancelling an older password request", async () => {
    const channels: SyntheticChannel[] = [];
    class SyntheticChannel {
      listener?: (event: MessageEvent) => Promise<void>;
      postMessage = vi.fn();
      close = vi.fn();
      constructor(readonly name: string) {
        channels.push(this);
      }
      addEventListener(_name: string, listener: (event: MessageEvent) => Promise<void>) {
        this.listener = listener;
      }
    }
    vi.stubGlobal("BroadcastChannel", SyntheticChannel);
    const held = deferred<Response>(),
      f = fixture(held);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent("guest"));
    let pending!: Promise<{ error: string | null }>;
    act(() => {
      pending = latestAuth.signIn("a@example.invalid", "synthetic-password");
    });
    await f.passwordStarted.promise;
    const channel = channels.find((item) => item.name === f.storageKey);
    expect(channel?.listener).toBeTypeOf("function");
    await act(async () => {
      // Model another tab's shared storage commit and its SDK event. No second
      // browser or Auth server is represented by this offline channel transport.
      f.values.set(f.storageKey, JSON.stringify(f.b));
      await channel!.listener!(
        new MessageEvent("message", { data: { event: "SIGNED_IN", session: f.b } }),
      );
      expect(await pending).toEqual({ error: expect.any(String) });
      held.resolve(json(f.a));
      await Promise.resolve();
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
    expect(f.storedAccount()).toBe(accountB);
    expect(channel!.postMessage).not.toHaveBeenCalled();
  });

  it("accepts an ordinary password login into both provider state and synchronous storage", async () => {
    const f = fixture();
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent("guest"));
    await act(async () => {
      expect(await latestAuth.signIn("a@example.invalid", "synthetic-password")).toEqual({
        error: null,
        userId: accountA,
      });
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountA);
    expect(f.storedAccount()).toBe(accountA);
    expect(f.transport).toHaveBeenCalledOnce();
  });

  it("unmount cancels before persistence and allows a new login before the ignored old response arrives", async () => {
    const held = deferred<Response>(),
      f = fixture(held);
    const view = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent("guest"));
    let old!: Promise<{ error: string | null }>;
    act(() => {
      old = latestAuth.signIn("a@example.invalid", "synthetic-password");
    });
    await f.passwordStarted.promise;
    view.unmount();
    await expect(old).resolves.toEqual({ error: expect.any(String) });
    expect(f.storedAccount()).toBeNull();
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent("guest"));
    await act(async () => {
      expect(await latestAuth.signIn("b@example.invalid", "synthetic-password")).toEqual({
        error: null,
        userId: accountB,
      });
    });
    expect(f.storedAccount()).toBe(accountB);
    await act(async () => {
      held.resolve(json(f.a));
      await Promise.resolve();
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
    expect(f.storedAccount()).toBe(accountB);
    expect(f.transport).toHaveBeenCalledTimes(2);
  });

  it("ignores superseded A in the SDK notification gap while real SDK setSession and provider both retain B", async () => {
    const f = fixture();
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("current-account")).toHaveTextContent("guest"));
    const entered = deferred<void>(),
      release = deferred<void>();
    // Only the scheduling gap is injected. The SDK still performs its real
    // token transform, guarded storage and all actual subscriber callbacks.
    type NotificationBoundary = {
      _notifyAllSubscribers: (
        event: string,
        session: Session | null,
        broadcast?: boolean,
      ) => Promise<void>;
    };
    const internal = f.client.auth as unknown as NotificationBoundary;
    const notify = internal._notifyAllSubscribers.bind(internal);
    const sdkNotifications: string[] = [];
    vi.spyOn(internal, "_notifyAllSubscribers").mockImplementation(
      async (event, session, broadcast) => {
        if (event === "SIGNED_IN" && session?.user.id === accountA) {
          entered.resolve();
          await release.promise;
        }
        if (event === "SIGNED_IN") sdkNotifications.push(session?.user.id ?? "none");
        await notify(event, session, broadcast);
      },
    );
    let old!: Promise<{ error: string | null }>;
    act(() => {
      old = latestAuth.signIn("a@example.invalid", "synthetic-password");
    });
    await entered.promise;
    expect(f.storedAccount()).toBe(accountA);
    await act(async () => {
      const result = await f.client.auth.setSession({
        access_token: f.b.access_token,
        refresh_token: f.b.refresh_token,
      });
      expect(result.error).toBeNull();
    });
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
    expect(f.storedAccount()).toBe(accountB);
    await act(async () => {
      release.resolve();
      await old;
    });
    expect(sdkNotifications).toEqual([accountB, accountA]);
    expect(screen.getByTestId("current-account")).toHaveTextContent(accountB);
    expect(f.storedAccount()).toBe(accountB);
    expect(f.transport).toHaveBeenCalledTimes(2);
  });
});
