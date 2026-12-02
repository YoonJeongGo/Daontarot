import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  cancelPasswordLogin,
  passwordLoginFetch,
  passwordLoginStorage,
  runPasswordLogin,
} from "./password-login-attempt";

let serial = 0;
function fixture(transport: typeof fetch) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
  const client = createClient("http://127.0.0.1:54321", "synthetic-public-key", {
    global: { fetch: passwordLoginFetch("http://127.0.0.1:54321", transport) },
    auth: {
      storage: passwordLoginStorage(storage),
      storageKey: "cancel-test-" + ++serial,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return { client, values };
}
const response = () =>
  new Response(
    JSON.stringify({
      access_token: "synthetic-access",
      refresh_token: "synthetic-refresh",
      token_type: "bearer",
      expires_in: 3600,
      user: { id: "synthetic-user", aud: "authenticated" },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
describe("password request cancellation before global Auth session acceptance", () => {
  it("releases a cancelled request even if the transport never settles, allowing a new attempt", async () => {
    const { client } = fixture(vi.fn(() => new Promise<Response>(() => {})));
    const controller = new AbortController();
    const result = runPasswordLogin(controller.signal, () =>
      client.auth.signInWithPassword({ email: "owned@example.invalid", password: "fixture-only" }),
    );
    controller.abort();
    await expect(result).resolves.toMatchObject({ data: { session: null }, error: { status: 0 } });
    await expect(runPasswordLogin(undefined, async () => "new attempt")).resolves.toBe(
      "new attempt",
    );
  });
  it("does not emit a stale SIGNED_IN after another account replaces an async storage write", async () => {
    let acknowledge!: () => void;
    let written!: () => void;
    const stored = new Promise<void>((r) => {
      written = r;
    });
    let value: string | null = null;
    const storage = {
      getItem: () => value,
      removeItem: () => {
        value = null;
      },
      setItem: (_: string, v: string) => {
        value = v;
        written();
        return new Promise<void>((r) => {
          acknowledge = r;
        });
      },
    };
    const client = createClient("http://127.0.0.1:54321", "synthetic-public-key", {
      global: {
        fetch: passwordLoginFetch("http://127.0.0.1:54321", vi.fn().mockResolvedValue(response())),
      },
      auth: {
        storage: passwordLoginStorage(storage),
        storageKey: "async-write",
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    const events: string[] = [];
    const { data } = client.auth.onAuthStateChange((e) => {
      events.push(e);
    });
    const result = runPasswordLogin(undefined, () =>
      client.auth.signInWithPassword({ email: "owned@example.invalid", password: "fixture-only" }),
    );
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await stored;
    value = JSON.stringify({ access_token: "other-account" });
    cancelPasswordLogin("other-account");
    acknowledge();
    await rejected;
    expect(value).toContain("other-account");
    expect(events).not.toContain("SIGNED_IN");
    data.subscription.unsubscribe();
  });
  it("uses the existing SDK and stores/emits a non-cancelled successful session", async () => {
    const { client, values } = fixture(vi.fn().mockResolvedValue(response()));
    const events: string[] = [];
    const { data } = client.auth.onAuthStateChange((e) => {
      events.push(e);
    });
    const r = await runPasswordLogin(undefined, () =>
      client.auth.signInWithPassword({ email: "owned@example.invalid", password: "fixture-only" }),
    );
    expect(r.error).toBeNull();
    expect([...values.values()].some((v) => v.includes("synthetic-access"))).toBe(true);
    expect(events).toContain("SIGNED_IN");
    data.subscription.unsubscribe();
  });
  it("rejects a late successful provider response without storage or SIGNED_IN, even when transport ignores abort", async () => {
    let release!: (v: Response) => void;
    const { client, values } = fixture(
      vi.fn(
        () =>
          new Promise<Response>((r) => {
            release = r;
          }),
      ),
    );
    const events: string[] = [];
    const { data } = client.auth.onAuthStateChange((e) => {
      events.push(e);
    });
    const controller = new AbortController();
    const result = runPasswordLogin(controller.signal, () =>
      client.auth.signInWithPassword({ email: "owned@example.invalid", password: "fixture-only" }),
    );
    controller.abort();
    release(response());
    await expect(result).resolves.toMatchObject({
      data: { session: null, user: null },
      error: { name: "AuthRetryableFetchError", status: 0 },
    });
    expect(values.size).toBe(0);
    expect(events).not.toContain("SIGNED_IN");
    expect((await client.auth.getSession()).data.session).toBeNull();
    data.subscription.unsubscribe();
  });
  it("guards delayed body parsing and cancellation by a different account or logout", async () => {
    let release!: (v: unknown) => void;
    let bodyStarted!: () => void;
    const started = new Promise<void>((r) => {
      bodyStarted = r;
    });
    const r = response();
    vi.spyOn(r, "json").mockImplementation(() => {
      bodyStarted();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const { client, values } = fixture(vi.fn().mockResolvedValue(r));
    const result = runPasswordLogin(undefined, () =>
      client.auth.signInWithPassword({ email: "owned@example.invalid", password: "fixture-only" }),
    );
    await started;
    cancelPasswordLogin("other-account-access");
    release(await response().json());
    await expect(result).resolves.toMatchObject({
      data: { session: null, user: null },
      error: { name: "AuthRetryableFetchError", status: 0 },
    });
    expect(values.size).toBe(0);
  });
  it("blocks cancellation in the narrow interval between parsing and storage", async () => {
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    const guarded = passwordLoginStorage(storage)!;
    const controller = new AbortController();
    await expect(
      runPasswordLogin(controller.signal, async () => {
        const r = await passwordLoginFetch(
          "http://127.0.0.1:54321",
          vi.fn().mockResolvedValue(response()),
        )("http://127.0.0.1:54321/auth/v1/token?grant_type=password");
        const body = await r.json();
        controller.abort();
        guarded.setItem("session", JSON.stringify(body));
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
