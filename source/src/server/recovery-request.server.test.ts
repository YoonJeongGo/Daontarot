import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRecoveryLedger } from "./recovery-request-core";
import { recoveryStoreFixture } from "@/test/recovery-store-fixture";
const sdk = vi.hoisted(() => ({
  create: vi.fn(),
  reset: vi.fn(),
  exchange: vi.fn(),
  user: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: sdk.create }));
import {
  createSupabaseRecoveryProvider,
  handleRecoveryCallback,
  handleRecoveryRequest,
  localRecoveryConfig,
  recoveryLedgerConfiguration,
} from "./recovery-request.server";
const origin = "http://127.0.0.1:8080",
  authOrigin = "http://127.0.0.1:55431";
const requestId = "10000000-0000-4000-8000-000000000001",
  browser = "a".repeat(64);
const config = { appOrigin: origin, authOrigin, publishableKey: "sb_publishable_synthetic" };
const headers = {
  origin,
  cookie: `daon_local_recovery_browser=${browser}`,
  "content-type": "application/json",
};
beforeEach(() => {
  vi.clearAllMocks();
  sdk.create.mockReturnValue({
    auth: {
      resetPasswordForEmail: sdk.reset,
      exchangeCodeForSession: sdk.exchange,
      getUser: sdk.user,
      updateUser: sdk.update,
    },
  });
  sdk.reset.mockResolvedValue({ error: null });
  sdk.exchange.mockResolvedValue({ error: null });
  sdk.user.mockResolvedValue({
    data: { user: { id: "synthetic", email: "synthetic@example.invalid" } },
    error: null,
  });
  sdk.update.mockResolvedValue({ error: null });
});
function runtime(enabled = true) {
  const provider = {
    request: vi.fn().mockResolvedValue("accepted" as const),
    exchange: vi.fn().mockResolvedValue({ id: "synthetic", email: "synthetic@example.invalid" }),
    verify: vi.fn().mockResolvedValue({ id: "synthetic", email: "synthetic@example.invalid" }),
    updatePassword: vi.fn().mockResolvedValue(true),
    forget: vi.fn(),
  };
  return {
    config: enabled ? config : null,
    provider,
    ledger: createRecoveryLedger({
      store: recoveryStoreFixture().store,
      bindingKey: "10".repeat(32),
      enabled: () => enabled,
      createProvider: () => provider,
    }),
  };
}
const request = (body: unknown, changed: Record<string, string> = {}) =>
  new Request(`${origin}/api/public/auth/recovery`, {
    method: "POST",
    headers: { ...headers, ...changed },
    body: JSON.stringify(body),
  });
describe("loopback-only recovery transport with injected local ledger", () => {
  it("is disabled without an explicit verified local sink and never accepts secret keys or external targets", () => {
    expect(localRecoveryConfig({})).toBeNull();
    const env = {
      DAON_RECOVERY_MODE: "isolated-sink",
      DAON_RECOVERY_LOCAL_SINK_VERIFIED: "recovery-local-v2",
      DAON_RECOVERY_APP_ORIGIN: origin,
      SUPABASE_URL: authOrigin,
      SUPABASE_PUBLISHABLE_KEY: config.publishableKey,
    };
    expect(localRecoveryConfig(env)).toEqual(config);
    expect(
      localRecoveryConfig({ ...env, SUPABASE_URL: "https://production.supabase.co" }),
    ).toBeNull();
    expect(
      localRecoveryConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: "sb_secret_forbidden" }),
    ).toBeNull();
    expect(
      localRecoveryConfig({ ...env, DAON_RECOVERY_APP_ORIGIN: `${origin}/elsewhere` }),
    ).toBeNull();
  });
  it("sets a bounded HttpOnly same-site browser binding and returns truthful disabled capability", async () => {
    const state = runtime(false);
    const response = await handleRecoveryRequest(
      new Request(`${origin}/api/public/auth/recovery`),
      state,
    );
    expect(await response.json()).toEqual({
      enabled: false,
      method: "email",
      policyVersion: "recovery-local-v2",
    });
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict; Max-Age=3600/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const denied = await handleRecoveryRequest(
      request({ requestId, email: "synthetic@example.invalid" }),
      state,
    );
    expect((await denied.json()).status).toBe("disabled");
    expect(state.provider.request).not.toHaveBeenCalled();
  });
  it("validates input/origin/browser, rejects return destinations and current-account requests", async () => {
    const state = runtime();
    const input = { requestId, email: "synthetic@example.invalid" };
    for (const invalid of [
      request({ ...input, redirectTo: "https://other.invalid" }),
      request({ ...input, email: "bad" }),
      request(input, { origin: "https://other.invalid" }),
      request(input, { cookie: "" }),
      request(input, { authorization: "Bearer synthetic-current-account" }),
      request(input, { "content-type": "application/json-anything" }),
    ]) {
      expect((await handleRecoveryRequest(invalid, state)).status).toBe(400);
    }
    expect(state.provider.request).not.toHaveBeenCalled();
  });
  it("uses a fixed local callback, consumes the code once and redirects without tokens or arbitrary destinations", async () => {
    const state = runtime();
    await handleRecoveryRequest(request({ requestId, email: "synthetic@example.invalid" }), state);
    expect(state.provider.request).toHaveBeenCalledWith(
      "synthetic@example.invalid",
      `${origin}/api/public/auth/recovery/callback?requestId=${requestId}`,
    );
    const callback = () =>
      new Request(
        `${origin}/api/public/auth/recovery/callback?requestId=${requestId}&code=synthetic-code`,
        { headers },
      );
    const response = await handleRecoveryCallback(callback(), state);
    expect(response.headers.get("location")).toBe(`/reset-password?recovery=${requestId}`);
    expect(response.headers.get("location")).not.toContain("code=");
    expect((await handleRecoveryCallback(callback(), state)).headers.get("location")).toBe(
      "/reset-password?err=used",
    );
    expect(state.provider.exchange).toHaveBeenCalledTimes(1);
    const completed = await handleRecoveryRequest(
      request({ requestId, password: "new-synthetic-password" }),
      state,
    );
    expect(await completed.json()).toEqual({ status: "changed" });
    expect(state.provider.updatePassword).toHaveBeenCalledTimes(1);
  });
  it("rejects another browser and a tampered callback without consuming the owner's request", async () => {
    const state = runtime();
    await handleRecoveryRequest(request({ requestId, email: "synthetic@example.invalid" }), state);
    const base = `${origin}/api/public/auth/recovery/callback?requestId=${requestId}&code=synthetic-code`;
    const other = await handleRecoveryCallback(
      new Request(base, {
        headers: { ...headers, cookie: `daon_local_recovery_browser=${"b".repeat(64)}` },
      }),
      state,
    );
    expect(other.headers.get("location")).toBe("/reset-password?err=invalid");
    const tampered = await handleRecoveryCallback(
      new Request(`${base}&redirectTo=https://other.invalid`, { headers }),
      state,
    );
    expect(tampered.headers.get("location")).toBe("/reset-password?err=invalid");
    expect(state.provider.exchange).not.toHaveBeenCalled();
  });
  it("calls only official Auth PKCE/recovery APIs and keeps session data in server memory", async () => {
    const provider = createSupabaseRecoveryProvider(config);
    expect(sdk.create.mock.calls[0][2].auth).toMatchObject({
      flowType: "pkce",
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
    expect(
      await provider.request(
        "synthetic@example.invalid",
        `${origin}/api/public/auth/recovery/callback?requestId=${requestId}`,
      ),
    ).toBe("accepted");
    expect(sdk.reset).toHaveBeenCalledWith("synthetic@example.invalid", {
      redirectTo: `${origin}/api/public/auth/recovery/callback?requestId=${requestId}`,
    });
    expect(await provider.exchange("synthetic-code")).toEqual({
      id: "synthetic",
      email: "synthetic@example.invalid",
    });
    await provider.updatePassword("synthetic-password");
    expect(sdk.exchange).toHaveBeenCalledWith("synthetic-code");
    expect(sdk.update).toHaveBeenCalledWith({ password: "synthetic-password" });
    const storage = sdk.create.mock.calls[0][2].auth.storage;
    storage.setItem("synthetic-session", "discard-me");
    provider.forget();
    expect(storage.getItem("synthetic-session")).toBeNull();
    expect(() => storage.setItem("late-session", "late-result")).toThrow(
      "RECOVERY_SESSION_DISCARDED",
    );
    expect(await provider.verify()).toBeNull();
    expect(await provider.updatePassword("never-send")).toBe(false);
    expect(sdk.update).toHaveBeenCalledTimes(1);
  });
  it("configures durable metadata independently from disabled delivery using only its own key", () => {
    const env = {
      DAON_RECOVERY_APP_ORIGIN: origin,
      SUPABASE_URL: authOrigin,
      SUPABASE_PUBLISHABLE_KEY: config.publishableKey,
    };
    expect(recoveryLedgerConfiguration(env)).toBeNull();
    expect(
      recoveryLedgerConfiguration({ ...env, DAON_MEDIA_SIGNING_KEY: "10".repeat(32) }),
    ).toBeNull();
    expect(localRecoveryConfig({ ...env, DAON_RECOVERY_SIGNING_KEY: "10".repeat(32) })).toBeNull();
    expect(
      recoveryLedgerConfiguration({ ...env, DAON_RECOVERY_SIGNING_KEY: "10".repeat(32) }),
    ).toMatchObject({ ...config, bindingKey: "10".repeat(32) });
    expect(
      recoveryLedgerConfiguration({
        ...env,
        DAON_RECOVERY_SIGNING_KEY: "10".repeat(32),
        SUPABASE_URL: "https://example.invalid",
      }),
    ).toBeNull();
  });
  it("does not expose address-specific Auth error responses but distinguishes transport failure", async () => {
    const provider = createSupabaseRecoveryProvider(config);
    sdk.reset.mockResolvedValueOnce({ error: { name: "AuthApiError", code: "user_not_found" } });
    expect(await provider.request("unknown@example.invalid", `${origin}/callback`)).toBe(
      "accepted",
    );
    sdk.reset.mockResolvedValueOnce({ error: { name: "AuthRetryableFetchError" } });
    expect(await provider.request("synthetic@example.invalid", `${origin}/callback`)).toBe(
      "failed",
    );
  });
});
