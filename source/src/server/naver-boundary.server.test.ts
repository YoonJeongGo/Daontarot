// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  createNaverBoundaryHandlers,
  handleNaverBoundaryRequest,
  naverBoundaryConfig,
  NAVER_BOUNDARY_API_PATH,
  NAVER_BOUNDARY_VERSION,
  type NaverBoundaryPayload,
} from "./naver-boundary.server";
import { NAVER_LOCAL_CONTRACT } from "@/lib/naver-connection";

const origin = "http://127.0.0.1:4173";
const owner = "40000000-0000-4000-8000-000000000001";
const session = "40000000-0000-4000-8000-000000000002";
const config = {
  appOrigin: origin,
  supabaseOrigin: "http://127.0.0.1:55431",
  publishableKey: "sb_publishable_synthetic",
  signingKey: "11".repeat(32),
};
function setup() {
  const action = vi.fn(async (payload: NaverBoundaryPayload) => ({
    status:
      payload.action === "begin" ? "PENDING_LOCAL_BOUNDARY_ONLY" : "CALLBACK_CONSUMED_NO_PROVIDER",
  }));
  const verifyCaller = vi.fn(async (request: Request) => {
    const token = request.headers.get("authorization");
    if (token === "Bearer invalid") throw new Error("invalid caller");
    return token
      ? { userId: owner, sessionId: session, token: "synthetic-token" }
      : { userId: null, sessionId: null, token: null };
  });
  const handlers = createNaverBoundaryHandlers({ config, action, verifyCaller });
  const get = () => handlers.request(new Request(origin + NAVER_BOUNDARY_API_PATH));
  const post = (body: unknown, cookie: string, extra: Record<string, string> = {}) =>
    handlers.request(
      new Request(origin + NAVER_BOUNDARY_API_PATH, {
        method: "POST",
        headers: { origin, "content-type": "application/json", cookie, ...extra },
        body: JSON.stringify(body),
      }),
    );
  const callback = (query: string, cookie: string, extra: Record<string, string> = {}) =>
    handlers.callback(
      new Request(origin + NAVER_LOCAL_CONTRACT.callbackPath + "?" + query, {
        method: "POST",
        headers: { origin, cookie, ...extra },
      }),
    );
  const cookie = async () => (await get()).headers.get("set-cookie")!.split(";")[0];
  return { action, verifyCaller, handlers, get, post, callback, cookie };
}
const begin = { action: "begin", purpose: "sign_in", confirmed: true, returnTo: "/mypage" };
const state = "a".repeat(64);
describe("inactive Naver trusted HTTP boundary (mock Auth/RPC, no provider)", () => {
  it("creates a signed HttpOnly binding and derives anonymous state from the Request", async () => {
    const s = setup(),
      response = await s.get();
    expect(response.headers.get("set-cookie")).toMatch(
      /^[^=]+=[a-f0-9]{64}\.[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=300$/,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const result = await s.post(begin, cookie),
      data = await result.json();
    expect(result.status).toBe(200);
    expect(data.state).toMatch(/^[a-f0-9]{64}$/);
    expect(data).toMatchObject({
      providerEnabled: false,
      sessionIssued: false,
      identityLinked: false,
    });
    const payload = s.action.mock.calls[0][0];
    expect(payload).toMatchObject({
      version: NAVER_BOUNDARY_VERSION,
      action: "begin",
      userId: null,
      sessionId: null,
      purpose: "sign_in",
      returnTo: "/mypage",
    });
    expect(payload.stateHash).toBe(createHash("sha256").update(data.state).digest("hex"));
    expect(payload.browserHash).not.toContain(cookie.split("=")[1]);
  });
  it("binds link purpose to the newly verified caller and session", async () => {
    const s = setup();
    expect(
      (
        await s.post(
          { ...begin, purpose: "link", returnTo: "/account-settings" },
          await s.cookie(),
          { authorization: "Bearer owner" },
        )
      ).status,
    ).toBe(200);
    expect(s.action.mock.calls[0][0]).toMatchObject({
      userId: owner,
      sessionId: session,
      purpose: "link",
      returnTo: "/account-settings",
    });
    expect(s.verifyCaller.mock.calls.at(-1)![0].headers.get("authorization")).toBe("Bearer owner");
  });
  it("renews the same signed browser cookie on successful begin after an earlier bootstrap", async () => {
    // A test cookie jar enforces Max-Age against Vitest's fake Date. No host,
    // browser, database or provider clock is changed by this HTTP mock test.
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.parse("2026-10-31T00:00:00.000Z");
    let jar: { value: string; expiresAt: number } | undefined;
    const receive = (result: Response) => {
      const setCookie = result.headers.get("set-cookie");
      if (!setCookie) return;
      const seconds = Number(setCookie.match(/; Max-Age=(\d+)$/)?.[1]);
      expect(seconds).toBe(NAVER_LOCAL_CONTRACT.stateLifetimeMs / 1000);
      jar = { value: setCookie.split(";")[0], expiresAt: Date.now() + seconds * 1000 };
    };
    const cookieHeader = () => (jar && Date.now() < jar.expiresAt ? jar.value : "");
    try {
      vi.setSystemTime(start);
      const s = setup();
      const bootstrap = await s.get();
      receive(bootstrap);
      const originalCookie = cookieHeader();
      const bootstrapExpiry = jar!.expiresAt;
      vi.setSystemTime(start + 4 * 60_000);
      const started = await s.post(begin, cookieHeader());
      expect(started.status).toBe(200);
      expect(started.headers.get("set-cookie")).toBe(bootstrap.headers.get("set-cookie"));
      receive(started);
      expect(cookieHeader()).toBe(originalCookie);
      expect(jar!.expiresAt).toBe(Date.now() + NAVER_LOCAL_CONTRACT.stateLifetimeMs);
      const newState = (await started.json()).state;

      vi.setSystemTime(start + 6 * 60_000);
      expect(Date.now()).toBeGreaterThan(bootstrapExpiry);
      const completed = await s.callback(`state=${newState}&code=synthetic-code`, cookieHeader());
      expect(completed.status).toBe(200);
      expect(await completed.json()).toMatchObject({
        status: "CALLBACK_CONSUMED_NO_PROVIDER",
        providerEnabled: false,
        sessionIssued: false,
        identityLinked: false,
      });
      expect(s.action.mock.calls[1][0].browserHash).toBe(s.action.mock.calls[0][0].browserHash);
      expect(completed.headers.get("set-cookie")).toBeNull();

      vi.setSystemTime(jar!.expiresAt + 1);
      expect(cookieHeader()).toBe("");
      expect(
        (await s.callback(`state=${newState}&code=synthetic-code`, cookieHeader())).status,
      ).toBe(503);
      expect(s.action).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    { outcome: "LIMITED", expected: 429 },
    { outcome: "INVALID_OR_USED", expected: 409 },
    { outcome: "STORE_FAILURE", expected: 503 },
  ])("does not renew a cookie when begin fails: $outcome", async ({ outcome, expected }) => {
    const s = setup();
    const cookie = await s.cookie();
    if (outcome === "STORE_FAILURE") s.action.mockRejectedValueOnce(new Error("store failed"));
    else s.action.mockResolvedValueOnce({ status: outcome });
    const result = await s.post(begin, cookie);
    expect(result.status).toBe(expected);
    expect(result.headers.get("set-cookie")).toBeNull();
    expect(await result.json()).not.toHaveProperty("state");
  });
  it.each(["status", "cancel"] as const)("does not extend the cookie during %s", async (action) => {
    const s = setup();
    s.action.mockResolvedValueOnce({
      status: action === "status" ? "PENDING_LOCAL_BOUNDARY_ONLY" : "CANCELLED",
    });
    const result = await s.post({ action, state }, await s.cookie());
    expect(result.status).toBe(200);
    expect(result.headers.get("set-cookie")).toBeNull();
    expect(await result.json()).not.toHaveProperty("state");
  });
  it.each([
    { ...begin, purpose: "link" },
    { ...begin, confirmed: false },
    { ...begin, returnTo: "https://evil.invalid" },
    { ...begin, returnTo: "/mypage?code=bad" },
    { ...begin, userId: owner },
    { ...begin, sessionBinding: "forged" },
    { ...begin, browserBinding: "forged" },
    { ...begin, profile: { response: { id: "forged" } } },
    { ...begin, providerResponse: {} },
  ])("rejects untrusted purpose/return/profile/context fields: %j", async (input) => {
    const s = setup();
    expect((await s.post(input, await s.cookie())).status).toBe(400);
    expect(s.action).not.toHaveBeenCalled();
  });
  it("rejects sign-in on an authenticated caller and never falls back after invalid Auth", async () => {
    const s = setup(),
      cookie = await s.cookie();
    expect((await s.post(begin, cookie, { authorization: "Bearer owner" })).status).toBe(400);
    expect((await s.post(begin, cookie, { authorization: "Bearer invalid" })).status).toBe(503);
    expect(s.action).not.toHaveBeenCalled();
  });
  it("rejects forged or duplicated browser cookies, missing origin and cross-site requests", async () => {
    const s = setup(),
      cookie = await s.cookie();
    for (const invalidCookie of [
      "",
      cookie + "; " + cookie,
      cookie.slice(0, -1) + (cookie.endsWith("0") ? "1" : "0"),
    ])
      expect((await s.post(begin, invalidCookie)).status).toBe(503);
    expect((await s.post(begin, cookie, { origin: "https://evil.invalid" })).status).toBe(400);
    expect((await s.post(begin, cookie, { origin: "" })).status).toBe(400);
    expect((await s.post(begin, cookie, { "sec-fetch-site": "cross-site" })).status).toBe(400);
    expect(s.action).not.toHaveBeenCalled();
  });
  it("consumes only validated callback metadata, never sends raw code or profile to storage", async () => {
    const s = setup(),
      cookie = await s.cookie();
    expect((await s.callback(`state=${state}&code=synthetic-code`, cookie)).status).toBe(200);
    expect(s.action.mock.calls[0][0]).toMatchObject({ action: "consume", callbackKind: "code" });
    expect(JSON.stringify(s.action.mock.calls[0][0])).not.toContain("synthetic-code");
  });
  it.each([
    `state=${state}&code=a&code=b`,
    `state=${state}&code=a&profile=x`,
    `state=${state}&code=a&userId=${owner}`,
    `state=${state}&code=a&state=${state}`,
    "code=a",
    "state=bad&code=a",
  ])("rejects ambiguous/synthetic callback input %s before storage", async (query) => {
    const s = setup();
    expect((await s.callback(query, await s.cookie())).status).toBe(400);
    expect(s.action).not.toHaveBeenCalled();
  });
  it("burns the bound state for invalid code/error combinations through the durable action", async () => {
    const s = setup();
    await s.callback(`state=${state}&code=a&error=access_denied`, await s.cookie());
    expect(s.action.mock.calls[0][0].callbackKind).toBe("invalid");
  });
  it("does not activate an external GET callback, accept callback bodies or another path", async () => {
    const s = setup(),
      cookie = await s.cookie();
    for (const request of [
      new Request(origin + NAVER_LOCAL_CONTRACT.callbackPath + `?state=${state}&code=a`),
      new Request(origin + NAVER_LOCAL_CONTRACT.callbackPath + `?state=${state}&code=a`, {
        method: "POST",
        headers: { origin, cookie },
        body: JSON.stringify({ profile: { id: "fake" } }),
      }),
      new Request(origin + "/wrong" + `?state=${state}&code=a`, {
        method: "POST",
        headers: { origin, cookie },
      }),
    ])
      expect((await s.handlers.callback(request)).status).toBe(400);
    expect(s.action).not.toHaveBeenCalled();
  });
  it("requires a new verified caller for cancel/status too, and closes on store failure", async () => {
    const s = setup(),
      cookie = await s.cookie();
    await s.post({ action: "cancel", state }, cookie, { authorization: "Bearer owner" });
    expect(s.action.mock.calls[0][0]).toMatchObject({
      action: "cancel",
      userId: owner,
      sessionId: session,
    });
    s.action.mockRejectedValueOnce(new Error("private database failure"));
    const result = await s.post({ action: "status", state }, cookie);
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain("private database failure");
  });
});
describe("Naver boundary configuration gate", () => {
  const env = {
    DAON_NAVER_BOUNDARY_MODE: "isolated-disabled-provider",
    DAON_NAVER_BOUNDARY_APP_ORIGIN: origin,
    SUPABASE_URL: config.supabaseOrigin,
    SUPABASE_PUBLISHABLE_KEY: config.publishableKey,
    DAON_NAVER_BOUNDARY_SIGNING_KEY: config.signingKey,
  };
  it("requires a dedicated key and explicit isolated mode without enabling the registry", () => {
    expect(naverBoundaryConfig(env)?.appOrigin).toBe(origin);
    expect(NAVER_LOCAL_CONTRACT.registryEnabled).toBe(false);
    expect(NAVER_LOCAL_CONTRACT.sessionIssuance).toBe(false);
  });
  it.each([
    { DAON_NAVER_BOUNDARY_MODE: undefined },
    { DAON_NAVER_BOUNDARY_SIGNING_KEY: undefined },
    { DAON_NAVER_BOUNDARY_SIGNING_KEY: "bad" },
    { DAON_NAVER_BOUNDARY_APP_ORIGIN: "https://real.example" },
    { SUPABASE_URL: "https://production.supabase.co" },
    { SUPABASE_PUBLISHABLE_KEY: "sb_secret_forbidden" },
    { SUPABASE_URL: "http://127.0.0.1:55431/auth/v1" },
  ])("fails closed with invalid configuration %j", (change) =>
    expect(naverBoundaryConfig({ ...env, ...change })).toBeNull(),
  );
});

describe("runtime trusted Auth/HTTP wiring with mocked local Auth responses", () => {
  function runtimeFixture(claimChanges: Record<string, unknown> = {}) {
    vi.stubEnv("DAON_NAVER_BOUNDARY_MODE", "isolated-disabled-provider");
    vi.stubEnv("DAON_NAVER_BOUNDARY_APP_ORIGIN", origin);
    vi.stubEnv("SUPABASE_URL", config.supabaseOrigin);
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", config.publishableKey);
    vi.stubEnv("DAON_NAVER_BOUNDARY_SIGNING_KEY", config.signingKey);
    const token = [
      Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({
          sub: owner,
          role: "authenticated",
          session_id: session,
          exp: Math.floor(Date.now() / 1000) + 600,
          ...claimChanges,
        }),
      ).toString("base64url"),
      "synthetic-signature",
    ].join(".");
    const calls: { url: string; init?: RequestInit }[] = [];
    const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });
      if (url === config.supabaseOrigin + "/auth/v1/user")
        return Response.json({
          id: owner,
          aud: "authenticated",
          role: "authenticated",
          created_at: "2026-01-01T00:00:00Z",
        });
      if (url === config.supabaseOrigin + "/rest/v1/rpc/naver_boundary_action")
        return Response.json({ status: "PENDING_LOCAL_BOUNDARY_ONLY" });
      throw new Error("Unexpected network target");
    });
    vi.stubGlobal("fetch", network);
    return { token, calls, network };
  }
  it("checks Auth's current user before reading session claims and sends the same caller JWT to the guarded RPC", async () => {
    const f = runtimeFixture();
    const get = await handleNaverBoundaryRequest(
      new Request(origin + NAVER_BOUNDARY_API_PATH, {
        headers: { authorization: `Bearer ${f.token}` },
      }),
    );
    const cookie = get.headers.get("set-cookie")!.split(";")[0];
    const result = await handleNaverBoundaryRequest(
      new Request(origin + NAVER_BOUNDARY_API_PATH, {
        method: "POST",
        headers: {
          origin,
          cookie,
          authorization: `Bearer ${f.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...begin, purpose: "link" }),
      }),
    );
    expect(result.status).toBe(200);
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/auth/v1/user",
      "/auth/v1/user",
      "/rest/v1/rpc/naver_boundary_action",
    ]);
    const rpc = f.calls.at(-1)!;
    expect(new Headers(rpc.init?.headers).get("authorization")).toBe(`Bearer ${f.token}`);
    const body = JSON.parse(String(rpc.init?.body));
    expect(JSON.parse(body.p_payload)).toMatchObject({
      userId: owner,
      sessionId: session,
      purpose: "link",
    });
    expect(body.p_signature).toMatch(/^[a-f0-9]{64}$/);
    expect(body.p_payload).not.toContain(f.token);
  });
  it.each([
    { sub: "40000000-0000-4000-8000-000000000099" },
    { role: "service_role" },
    { session_id: null },
    { exp: 1 },
  ])("rejects mismatched Auth/session claims %j", async (claims) => {
    const f = runtimeFixture(claims);
    expect(
      (
        await handleNaverBoundaryRequest(
          new Request(origin + NAVER_BOUNDARY_API_PATH, {
            headers: { authorization: `Bearer ${f.token}` },
          }),
        )
      ).status,
    ).toBe(503);
    expect(f.calls.every((c) => new URL(c.url).pathname === "/auth/v1/user")).toBe(true);
  });
  it("never trusts a decoded token after upstream Auth rejects it", async () => {
    const f = runtimeFixture();
    f.network.mockImplementation(async () =>
      Response.json({ message: "invalid token" }, { status: 401 }),
    );
    const result = await handleNaverBoundaryRequest(
      new Request(origin + NAVER_BOUNDARY_API_PATH, {
        headers: { authorization: `Bearer ${f.token}` },
      }),
    );
    expect(result.status).toBe(503);
    expect(result.headers.get("set-cookie")).toBeNull();
  });
});
