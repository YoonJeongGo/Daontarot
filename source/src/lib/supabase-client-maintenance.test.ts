import { afterEach, describe, expect, it, vi } from "vitest";

type Storage = {
  getItem: (key: string) => string | null | Promise<string | null>;
  setItem: (key: string, value: string) => void | Promise<void>;
  removeItem: (key: string) => void | Promise<void>;
};
type Options = {
  global: { fetch: typeof fetch };
  auth: { storage?: Storage; persistSession: boolean; autoRefreshToken: boolean };
};
const factory = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({ createClient: factory }));

const origin = "http://127.0.0.1:54321";
const passwordUrl = `${origin}/auth/v1/token?grant_type=password`;
const payload = { access_token: "synthetic-password-access", user: { id: "synthetic-account" } };
const response = () => new Response(JSON.stringify(payload), { status: 200 });

async function load(transport = vi.fn<typeof fetch>().mockResolvedValue(response())) {
  vi.resetModules();
  vi.stubEnv("VITE_SUPABASE_URL", origin);
  vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "synthetic-public-key");
  vi.stubGlobal("fetch", transport);
  factory.mockReturnValue({ auth: {} });
  const { supabase } = await import("@/integrations/supabase/client");
  expect(factory).not.toHaveBeenCalled();
  // Exercise the shipped generated entry point, not a hand-built copy of its
  // options. Regeneration that drops either guard must fail these checks.
  void supabase.auth;
  expect(factory).toHaveBeenCalledOnce();
  const options = factory.mock.calls[0][2] as Options;
  const coordinator = await import("@/lib/password-login-attempt");
  return { options, coordinator, transport };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generated Supabase entry point preserves the non-generated auth boundary", () => {
  it("rejects a cancelled late response through the actual client fetch option", async () => {
    let resolve!: (value: Response) => void;
    const f = await load(
      vi.fn<typeof fetch>(() => new Promise<Response>((done) => (resolve = done))),
    );
    const controller = new AbortController();
    const pending = f.coordinator.runPasswordLogin(controller.signal, () =>
      f.options.global.fetch(passwordUrl),
    );
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    resolve(response());
    await rejected;
    expect(localStorage.length).toBe(0);
  });

  it("rejects cancellation after body parsing before the actual client storage accepts it", async () => {
    const f = await load();
    const controller = new AbortController();
    await expect(
      f.coordinator.runPasswordLogin(controller.signal, async () => {
        const body = await (await f.options.global.fetch(passwordUrl)).json();
        controller.abort();
        await f.options.auth.storage!.setItem("synthetic-session", JSON.stringify(body));
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(localStorage.getItem("synthetic-session")).toBeNull();
  });

  it("keeps normal local storage, existing sessions and an already accepted login", async () => {
    const f = await load();
    expect(f.options.auth.persistSession).toBe(true);
    expect(f.options.auth.autoRefreshToken).toBe(true);
    localStorage.setItem("existing-session", "synthetic-existing-session");
    expect(await f.options.auth.storage!.getItem("existing-session")).toBe(
      "synthetic-existing-session",
    );
    const controller = new AbortController();
    await f.coordinator.runPasswordLogin(controller.signal, async () => {
      const body = await (await f.options.global.fetch(passwordUrl)).json();
      await f.options.auth.storage!.setItem("synthetic-session", JSON.stringify(body));
      controller.abort(); // Cancel UI work after acceptance is not a logout.
    });
    expect(JSON.parse(localStorage.getItem("synthetic-session")!)).toEqual(payload);
    await f.options.auth.storage!.removeItem("synthetic-session");
    expect(localStorage.getItem("synthetic-session")).toBeNull();
    expect(localStorage.getItem("existing-session")).toBe("synthetic-existing-session");
  });

  it.each([
    `${origin}/auth/v1/token?grant_type=refresh_token`,
    `${origin}/auth/v1/token?grant_type=pkce`,
    `${origin}/auth/v1/logout`,
    `${origin}/auth/v1/user`,
    "https://unrelated.example.invalid/auth/v1/token?grant_type=password",
  ])("does not attach password cancellation to another request: %s", async (url) => {
    const f = await load();
    await f.coordinator.runPasswordLogin(undefined, async () => {
      f.coordinator.cancelPasswordLogin();
      const unrelated = new AbortController();
      const init = { method: "POST", signal: unrelated.signal };
      expect(await f.options.global.fetch(url, init)).toBeInstanceOf(Response);
      expect(f.transport).toHaveBeenCalledExactlyOnceWith(url, init);
      expect(unrelated.signal.aborted).toBe(false);
      await f.options.auth.storage!.setItem(
        "other-session",
        JSON.stringify({ access_token: "synthetic-other-access" }),
      );
      expect(localStorage.getItem("other-session")).toContain("synthetic-other-access");
    });
  });

  it("preserves the existing preview broker storage and trusted editor acknowledgements", async () => {
    const project = "10000000-0000-4000-8000-000000000001";
    vi.stubGlobal("location", {
      hostname: `${project}.lovableproject.com`,
      ancestorOrigins: ["https://lovable.dev"],
    });
    const messages: { type: string; key: string; value?: string; requestId: string }[] = [];
    const postMessage = vi.fn((message, targetOrigin) => {
      expect(targetOrigin).toBe("https://lovable.dev");
      expect(message.projectId).toBe(project);
      messages.push(message);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: targetOrigin,
            data: {
              type: "lovable-preview-auth:result",
              requestId: message.requestId,
              ok: true,
              value: message.type.endsWith(":get") ? "synthetic-broker-session" : undefined,
            },
          }),
        );
      });
    });
    vi.spyOn(window, "parent", "get").mockReturnValue({ postMessage } as unknown as Window);
    const f = await load();
    expect(await f.options.auth.storage!.getItem("preview-session")).toBe(
      "synthetic-broker-session",
    );
    expect(localStorage.getItem("preview-session")).toBe("synthetic-broker-session");
    await f.coordinator.runPasswordLogin(undefined, async () => {
      const body = await (await f.options.global.fetch(passwordUrl)).json();
      await f.options.auth.storage!.setItem("preview-session", JSON.stringify(body));
    });
    expect(JSON.parse(localStorage.getItem("preview-session")!)).toEqual(payload);
    await f.options.auth.storage!.removeItem("preview-session");
    expect(localStorage.getItem("preview-session")).toBeNull();
    expect(messages.map((message) => message.type)).toEqual([
      "lovable-preview-auth:get",
      "lovable-preview-auth:set",
      "lovable-preview-auth:remove",
    ]);
  });

  it("keeps SSR storage undefined instead of introducing browser persistence", async () => {
    vi.stubGlobal("window", undefined);
    const f = await load();
    expect(f.options.auth.storage).toBeUndefined();
  });
});
