import { describe, expect, it, vi } from "vitest";
import {
  createNaverLocalBoundary,
  NAVER_LOCAL_CONTRACT,
  readNaverProfileSubject,
  resolveNaverLocalReturn,
  validateNaverLocalConfiguration,
  type NaverLocalConfiguration,
  type NaverLocalContext,
} from "./naver-connection";
import { naverLocalAdapterCapability, socialConnectionStatus } from "./social-connection";

const config: NaverLocalConfiguration = {
  clientId: "synthetic-owned-client",
  clientSecret: "synthetic-server-only-secret",
  appOrigin: "http://127.0.0.1:4173",
  callbackUrl: "http://127.0.0.1:4173/auth/naver/callback",
  registeredCallbackUrls: ["http://127.0.0.1:4173/auth/naver/callback"],
};
const anonymous: NaverLocalContext = {
  browserBinding: "synthetic-browser-binding-with-32-chars",
  sessionBinding: "synthetic-session-binding-with-32-chars",
  userId: null,
};
const owner: NaverLocalContext = { ...anonymous, userId: "synthetic-customer-a" };
const profile = {
  resultcode: "00",
  message: "success",
  response: {
    id: "app-scoped-synthetic-subject",
    email: "ignored@example.invalid",
    profile_image: "https://unused.invalid/photo.png",
    enc_id: "not-a-subject",
  },
};
function setup() {
  let clock = 1000;
  const boundary = createNaverLocalBoundary(config, () => clock);
  function begin(context = anonymous) {
    const start = boundary.begin(
      context,
      context.userId === null
        ? { purpose: "sign_in", confirmed: true }
        : { purpose: "link", confirmed: true },
      "/mypage",
    );
    const state = new URL(start.authorizationUrl).searchParams.get("state")!;
    const callback = `${config.callbackUrl}?${new URLSearchParams({ state, code: "synthetic-code" })}`;
    return { ...start, state, callback };
  }
  return {
    boundary,
    begin,
    setClock: (value: number) => {
      clock = value;
    },
  };
}
function accepted(
  boundary: ReturnType<typeof createNaverLocalBoundary>,
  callback: string,
  context = anonymous,
) {
  const result = boundary.callback(callback, context);
  expect(result.status).toBe("CALLBACK_ACCEPTED_NO_TOKEN_EXCHANGE");
  if (result.status !== "CALLBACK_ACCEPTED_NO_TOKEN_EXCHANGE") throw Error("unexpected rejection");
  return result.continuation;
}

describe("inactive Naver local OAuth2 boundary", () => {
  it("validates only a synthetic contract, makes no network/session/identity write and keeps registry blocked", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { boundary, begin } = setup();
    const request = begin();
    const url = new URL(request.authorizationUrl);
    expect(url.origin + url.pathname).toBe(NAVER_LOCAL_CONTRACT.authorizationEndpoint);
    expect([...url.searchParams.keys()].sort()).toEqual([
      "client_id",
      "redirect_uri",
      "response_type",
      "state",
    ]);
    expect(request.state).toMatch(/^[a-f0-9]{64}$/);
    expect(request.authorizationUrl).not.toContain(config.clientSecret);
    expect(request.authorizationUrl).not.toContain("nonce");
    expect(url.searchParams.get("redirect_uri")).toBe(config.callbackUrl);
    const result = boundary.inspectSyntheticProfile(
      accepted(boundary, request.callback),
      anonymous,
      profile,
    );
    expect(result).toEqual({
      status: "SYNTHETIC_PROFILE_CONTRACT_VALIDATED",
      subject: { clientId: config.clientId, id: profile.response.id },
      purpose: "sign_in",
      returnTo: "/mypage",
      sessionIssued: false,
      identityLinked: false,
      externalProviderVerified: false,
    });
    expect(JSON.stringify(result)).not.toMatch(/ignored|photo|enc_id|secret/);
    expect(fetch).not.toHaveBeenCalled();
    expect(naverLocalAdapterCapability()).toMatchObject({
      registryEnabled: false,
      sessionIssuance: false,
    });
    expect(socialConnectionStatus([]).find((x) => x.provider === "naver")?.status).toBe("BLOCKED");
  });
  it("does not retain mutable configuration or let it switch the app-scoped subject namespace", () => {
    const mutable = { ...config, registeredCallbackUrls: [...config.registeredCallbackUrls] };
    const boundary = createNaverLocalBoundary(mutable);
    mutable.clientId = "another-app";
    mutable.callbackUrl = "https://bad.invalid/auth/naver/callback";
    const start = boundary.begin(anonymous, { purpose: "sign_in", confirmed: true }, "/mypage");
    expect(new URL(start.authorizationUrl).searchParams.get("client_id")).toBe(config.clientId);
    expect(new URL(start.authorizationUrl).searchParams.get("redirect_uri")).toBe(
      config.callbackUrl,
    );
  });
  it.each(["", " ", "bad\nsecret"])(
    "rejects absent or malformed server credentials %j",
    (value) => {
      expect(() => validateNaverLocalConfiguration({ ...config, clientId: value })).toThrow(
        "NAVER_CONFIGURATION_INCOMPLETE",
      );
      expect(() => validateNaverLocalConfiguration({ ...config, clientSecret: value })).toThrow(
        "NAVER_CONFIGURATION_INCOMPLETE",
      );
    },
  );
  it.each([
    "https://unowned.invalid/auth/naver/callback",
    "http://localhost:4173/auth/naver/callback",
    "http://127.0.0.1:4173/auth/naver/callback?returnTo=/admin",
    "http://127.0.0.1:4173/auth/naver/callback#token",
    "http://127.0.0.1:4173/auth/kakao/callback",
    "http://user:password@127.0.0.1:4173/auth/naver/callback",
    "http://127.0.0.1:4173/other/../auth/naver/callback",
  ])("rejects callback configuration %s", (callbackUrl) => {
    expect(() => validateNaverLocalConfiguration({ ...config, callbackUrl })).toThrow(
      "NAVER_CALLBACK_INVALID",
    );
  });
  it("requires exact registered callback and safe application origin", () => {
    expect(() =>
      validateNaverLocalConfiguration({ ...config, registeredCallbackUrls: [] }),
    ).toThrow("NAVER_CALLBACK_INVALID");
    expect(() =>
      validateNaverLocalConfiguration({ ...config, appOrigin: "http://127.0.0.1:4173/path" }),
    ).toThrow("NAVER_CALLBACK_INVALID");
    expect(() =>
      validateNaverLocalConfiguration({ ...config, appOrigin: "http://public.invalid" }),
    ).toThrow("NAVER_CALLBACK_INVALID");
  });
  it.each([
    "//bad.invalid",
    "/mypage?token=secret",
    "/mypage#x",
    "/account-settings?returnTo=/admin",
    "/api/auth",
    "/admin",
    "https://safe.invalid/mypage",
    "/%2fadmin",
    "/mypage\\other",
  ])("rejects return %s", (value) => {
    expect(() => resolveNaverLocalReturn(value)).toThrow("NAVER_RETURN_INVALID");
  });
  it("allows both exact account destinations without replacing global login-return rules", () => {
    expect(resolveNaverLocalReturn("/mypage")).toBe("/mypage");
    expect(resolveNaverLocalReturn("/account-settings")).toBe("/account-settings");
  });
  it("requires explicit purpose and a matching anonymous or authenticated context", () => {
    const { boundary } = setup();
    expect(() =>
      boundary.begin(anonymous, { purpose: "link", confirmed: true }, "/mypage"),
    ).toThrow("NAVER_ACCOUNT_INTENT_MISMATCH");
    expect(() => boundary.begin(owner, { purpose: "sign_in", confirmed: true }, "/mypage")).toThrow(
      "NAVER_ACCOUNT_INTENT_MISMATCH",
    );
    expect(() =>
      boundary.begin(owner, { purpose: "link", confirmed: false } as never, "/mypage"),
    ).toThrow("NAVER_EXPLICIT_INTENT_REQUIRED");
    expect(() =>
      boundary.begin(
        { ...anonymous, browserBinding: "short" },
        { purpose: "sign_in", confirmed: true },
        "/mypage",
      ),
    ).toThrow("NAVER_CONTEXT_INVALID");
  });
  it("denies the other browser without consuming the legitimate browser's pending flow", () => {
    const { boundary, begin } = setup();
    const request = begin();
    expect(() =>
      boundary.callback(request.callback, {
        ...anonymous,
        browserBinding: "different-browser-binding-long-enough",
      }),
    ).toThrow("NAVER_BROWSER_CHANGED");
    accepted(boundary, request.callback);
  });
  it.each([
    { ...owner, userId: "synthetic-customer-b" },
    { ...owner, sessionBinding: "new-session-binding-long-enough-for-rotation" },
    { ...owner, userId: null },
  ])("burns flow on account/session switch and prevents switching back", (context) => {
    const { boundary, begin } = setup();
    const request = begin(owner);
    expect(() => boundary.callback(request.callback, context)).toThrow("NAVER_ACCOUNT_CHANGED");
    expect(() => boundary.callback(request.callback, owner)).toThrow("NAVER_STATE_INVALID_OR_USED");
  });
  it("snapshots the begin context and checks it again after callback", () => {
    const { boundary, begin } = setup();
    const mutable = { ...owner };
    const request = begin(mutable);
    mutable.userId = "synthetic-customer-b";
    const continuation = accepted(boundary, request.callback, owner);
    expect(() => boundary.inspectSyntheticProfile(continuation, mutable, profile)).toThrow(
      "NAVER_ACCOUNT_CHANGED",
    );
    expect(() => boundary.inspectSyntheticProfile(continuation, owner, profile)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
  });
  it.each([NAVER_LOCAL_CONTRACT.stateLifetimeMs, NAVER_LOCAL_CONTRACT.stateLifetimeMs + 1])(
    "expires at exact local deadline + %d",
    (elapsed) => {
      const { boundary, begin, setClock } = setup();
      const request = begin();
      setClock(1000 + elapsed);
      expect(() => boundary.callback(request.callback, anonymous)).toThrow(
        "NAVER_STATE_INVALID_OR_USED",
      );
    },
  );
  it("expires a consumed callback continuation too", () => {
    const { boundary, begin, setClock } = setup();
    const continuation = accepted(boundary, begin().callback);
    setClock(1000 + NAVER_LOCAL_CONTRACT.stateLifetimeMs);
    expect(() => boundary.inspectSyntheticProfile(continuation, anonymous, profile)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
  });
  it.each([NaN, Infinity, -1, Number.MAX_SAFE_INTEGER])(
    "fails closed on invalid local clock %s",
    (value) => {
      const { boundary, begin, setClock } = setup();
      const request = begin();
      setClock(value);
      expect(() => boundary.callback(request.callback, anonymous)).toThrow("NAVER_CLOCK_INVALID");
      setClock(1000);
      expect(() => boundary.callback(request.callback, anonymous)).toThrow(
        "NAVER_STATE_INVALID_OR_USED",
      );
    },
  );
  it("clock rollback invalidates pending flows", () => {
    const { boundary, begin, setClock } = setup();
    const request = begin();
    setClock(999);
    expect(() => boundary.callback(request.callback, anonymous)).toThrow("NAVER_CLOCK_INVALID");
  });
  it("consumes callback and profile continuation exactly once, including concurrent callers", async () => {
    const { boundary, begin } = setup();
    const request = begin();
    const attempts = await Promise.allSettled([
      Promise.resolve().then(() => boundary.callback(request.callback, anonymous)),
      Promise.resolve().then(() => boundary.callback(request.callback, anonymous)),
    ]);
    expect(attempts.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const success = attempts.find((x) => x.status === "fulfilled");
    if (
      success?.status !== "fulfilled" ||
      success.value.status !== "CALLBACK_ACCEPTED_NO_TOKEN_EXCHANGE"
    )
      throw Error("missing local callback");
    const continuation = success.value.continuation;
    boundary.inspectSyntheticProfile(continuation, anonymous, profile);
    expect(() => boundary.inspectSyntheticProfile(continuation, anonymous, profile)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
    expect(() => boundary.inspectSyntheticProfile({}, anonymous, profile)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
  });
  it("a new begin in the same browser invalidates both pending and callback-accepted older attempts", () => {
    const { boundary, begin } = setup();
    const first = begin();
    const second = begin();
    expect(first.state).not.toBe(second.state);
    expect(() => boundary.callback(first.callback, anonymous)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
    const continuation = accepted(boundary, second.callback);
    begin();
    expect(() => boundary.inspectSyntheticProfile(continuation, anonymous, profile)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
  });
  it("keeps explicit local cancel separate from provider errors and consumes both", () => {
    const { boundary, begin } = setup();
    const cancelled = begin();
    expect(boundary.cancel(anonymous)).toEqual({ status: "CANCELLED" });
    expect(() => boundary.callback(cancelled.callback, anonymous)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
    const denied = begin();
    const callback = `${config.callbackUrl}?state=${denied.state}&error=access_denied&error_description=user%20not%20logged%20in`;
    expect(boundary.callback(callback, anonymous)).toEqual({ status: "PROVIDER_REJECTED" });
    expect(() => boundary.callback(callback, anonymous)).toThrow("NAVER_STATE_INVALID_OR_USED");
  });
  it("invalidates late provider results after local cancel or logout", () => {
    for (const method of ["cancel", "invalidateBrowserSession"] as const) {
      const { boundary, begin } = setup();
      const continuation = accepted(boundary, begin().callback);
      boundary[method](anonymous);
      expect(() => boundary.inspectSyntheticProfile(continuation, anonymous, profile)).toThrow(
        "NAVER_STATE_INVALID_OR_USED",
      );
    }
  });
  it.each([
    "code=one&code=two",
    "code=x&error=server_error",
    "error_description=untrusted",
    "code=",
    "error=",
    "code=%00",
    "code=x&returnTo=https://bad.invalid",
  ])("rejects callback confusion %s", (query) => {
    const { boundary, begin } = setup();
    const { state } = begin();
    expect(() =>
      boundary.callback(`${config.callbackUrl}?state=${state}&${query}`, anonymous),
    ).toThrow("NAVER_CALLBACK_INVALID");
  });
  it("requires state and exact callback including no path normalization or fragment", () => {
    const { boundary, begin } = setup();
    const request = begin();
    for (const url of [
      config.callbackUrl + "?code=x",
      request.callback + "&state=" + request.state,
      request.callback + "#token",
      request.callback.replace("/auth/", "/other/../auth/"),
      request.callback.replace(":4173", ":9999"),
    ])
      expect(() => boundary.callback(url, anonymous)).toThrow("NAVER_CALLBACK_INVALID");
  });
  it("valid-looking state from another verifier is not accepted", () => {
    const one = setup(),
      two = setup();
    const request = one.begin();
    expect(() => two.boundary.callback(request.callback, anonymous)).toThrow(
      "NAVER_STATE_INVALID_OR_USED",
    );
  });
  it.each([
    null,
    [],
    { resultcode: "01", response: { id: "x" } },
    { resultcode: "00", response: {} },
    { resultcode: "00", response: { id: 10 } },
    { resultcode: "00", response: { id: " " } },
    { resultcode: "00", response: { id: "bad\nsubject" } },
    { resultcode: "00", response: { sub: "invented-oidc-subject" } },
    { resultcode: "00", error: "server_error", response: { id: "x" } },
  ])(
    "rejects malformed synthetic profile %# without accepting alternate subject or email",
    (payload) => {
      expect(() => readNaverProfileSubject(payload)).toThrow(/NAVER_(PROFILE|SUBJECT)_INVALID/);
    },
  );
  it("checks an existing app-scoped subject instead of matching email, and burns failure", () => {
    const { boundary } = setup();
    const request = boundary.begin(
      owner,
      { purpose: "link", confirmed: true, expectedSubject: "original-subject" },
      "/account-settings",
    );
    const state = new URL(request.authorizationUrl).searchParams.get("state");
    const continuation = accepted(
      boundary,
      `${config.callbackUrl}?state=${state}&code=synthetic`,
      owner,
    );
    expect(() => boundary.inspectSyntheticProfile(continuation, owner, profile)).toThrow(
      "NAVER_SUBJECT_CHANGED",
    );
    expect(() =>
      boundary.inspectSyntheticProfile(continuation, owner, {
        ...profile,
        response: { id: "original-subject" },
      }),
    ).toThrow("NAVER_STATE_INVALID_OR_USED");
  });
  it("accepts absent email without merging identities or altering an existing photo", () => {
    const { boundary, begin } = setup();
    const request = begin(owner);
    const result = boundary.inspectSyntheticProfile(
      accepted(boundary, request.callback, owner),
      owner,
      { resultcode: "00", response: { id: profile.response.id } },
    );
    expect(result.identityLinked).toBe(false);
    expect(result.subject.id).toBe(profile.response.id);
  });
  it("bounds memory and expires abandoned local attempts without token/session persistence", () => {
    const { boundary, setClock } = setup();
    for (let i = 0; i < NAVER_LOCAL_CONTRACT.maximumPendingFlows; i++)
      boundary.begin(
        { ...anonymous, browserBinding: `${anonymous.browserBinding}-${i}` },
        { purpose: "sign_in", confirmed: true },
        "/mypage",
      );
    expect(() =>
      boundary.begin(anonymous, { purpose: "sign_in", confirmed: true }, "/mypage"),
    ).toThrow("NAVER_LOCAL_CAPACITY");
    setClock(1000 + NAVER_LOCAL_CONTRACT.stateLifetimeMs);
    expect(
      boundary.begin(anonymous, { purpose: "sign_in", confirmed: true }, "/mypage").status,
    ).toBe("LOCAL_PLAN_ONLY");
  });
});
