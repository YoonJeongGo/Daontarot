// Local OAuth 2.0 contract only. No route, provider registration, network client,
// Supabase identity write, token exchange or session issuer imports this module.
// https://developers.naver.com/docs/login/api/api.md
// https://developers.naver.com/docs/login/profile/profile.md
// https://supabase.com/docs/guides/auth/custom-oauth-providers
export const NAVER_LOCAL_CONTRACT = Object.freeze({
  protocol: "naver-oauth2-code-profile-v1",
  ruleVersion: "naver-local-boundary-v1",
  registryEnabled: false,
  sessionIssuance: false,
  stateLifetimeMs: 5 * 60 * 1000,
  maximumPendingFlows: 64,
  callbackPath: "/auth/naver/callback",
  authorizationEndpoint: "https://nid.naver.com/oauth2.0/authorize",
  tokenEndpoint: "https://nid.naver.com/oauth2.0/token",
  profileEndpoint: "https://openapi.naver.com/v1/nid/me",
} as const);

export type NaverLocalConfiguration = {
  clientId: string;
  /** Server-only input. Validated for presence, never retained or returned. */
  clientSecret: string;
  appOrigin: string;
  callbackUrl: string;
  registeredCallbackUrls: readonly string[];
};

/** A future server route must obtain these from its own browser cookie and
 * freshly verified Auth session, never from callback query/body parameters.
 * sessionBinding must rotate on login, logout and account/session replacement.
 * The local verifier itself is not evidence that this server wiring exists. */
export type NaverLocalContext = Readonly<{
  browserBinding: string;
  sessionBinding: string;
  userId: string | null;
}>;

type StartIntent =
  | { purpose: "sign_in"; confirmed: true }
  | { purpose: "link"; confirmed: true; expectedSubject?: string };

export type NaverLocalCallbackResult =
  | { status: "PROVIDER_REJECTED" }
  | { status: "CALLBACK_ACCEPTED_NO_TOKEN_EXCHANGE"; continuation: object };

type Flow = {
  state: string;
  context: NaverLocalContext;
  purpose: "sign_in" | "link";
  expectedSubject?: string;
  returnTo: string;
  createdAt: number;
  expiresAt: number;
  phase: "pending" | "callback_accepted";
  continuation?: object;
};

function requireCondition(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}

function boundedText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value === value.trim() &&
    ![...value].some(
      (character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
    )
  );
}

function exactUrl(value: unknown): URL {
  requireCondition(typeof value === "string" && value.length <= 2048, "NAVER_CALLBACK_INVALID");
  requireCondition(!/[\\\s]/.test(value), "NAVER_CALLBACK_INVALID");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("NAVER_CALLBACK_INVALID");
  }
  requireCondition(
    !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")),
    "NAVER_CALLBACK_INVALID",
  );
  return url;
}

export function validateNaverLocalConfiguration(configuration: NaverLocalConfiguration) {
  requireCondition(
    boundedText(configuration.clientId, 256) && boundedText(configuration.clientSecret, 512),
    "NAVER_CONFIGURATION_INCOMPLETE",
  );
  const origin = exactUrl(configuration.appOrigin);
  const callback = exactUrl(configuration.callbackUrl);
  requireCondition(
    origin.href === `${origin.origin}/` &&
      !origin.search &&
      configuration.callbackUrl === callback.href &&
      callback.href === `${origin.origin}${NAVER_LOCAL_CONTRACT.callbackPath}` &&
      Array.isArray(configuration.registeredCallbackUrls) &&
      configuration.registeredCallbackUrls.length > 0 &&
      configuration.registeredCallbackUrls.length <= 8 &&
      configuration.registeredCallbackUrls.every((entry) => {
        const url = exactUrl(entry);
        return !url.search && url.pathname === NAVER_LOCAL_CONTRACT.callbackPath;
      }) &&
      configuration.registeredCallbackUrls.includes(callback.href),
    "NAVER_CALLBACK_INVALID",
  );
  // Config presence is not owned-provider registration or external verification.
  return Object.freeze({
    clientId: configuration.clientId,
    callbackUrl: callback.href,
    appOrigin: origin.origin,
    registryEnabled: false as const,
  });
}

/** This inactive adapter intentionally accepts only its two account destinations.
 * Expansion must adopt each destination's typed query contract, not arbitrary
 * return URLs, hashes or provider query parameters. */
export function resolveNaverLocalReturn(value: unknown): "/mypage" | "/account-settings" {
  requireCondition(value === "/mypage" || value === "/account-settings", "NAVER_RETURN_INVALID");
  return value;
}

export function readNaverProfileSubject(payload: unknown): string {
  requireCondition(
    payload && typeof payload === "object" && !Array.isArray(payload),
    "NAVER_PROFILE_INVALID",
  );
  const envelope = payload as Record<string, unknown>;
  requireCondition(
    envelope.resultcode === "00" && !Object.hasOwn(envelope, "error"),
    "NAVER_PROFILE_INVALID",
  );
  const response = envelope.response;
  requireCondition(
    response && typeof response === "object" && !Array.isArray(response),
    "NAVER_PROFILE_INVALID",
  );
  const subject = (response as Record<string, unknown>).id;
  requireCondition(
    Object.hasOwn(response, "id") && boundedText(subject, 512),
    "NAVER_SUBJECT_INVALID",
  );
  // response.id is app-scoped. Ignore email, enc_id, arbitrary sub/id_token and
  // photo fields; none is an account-merging or profile-overwrite instruction.
  return subject;
}

function validateContext(context: NaverLocalContext) {
  requireCondition(
    boundedText(context.browserBinding, 256) &&
      context.browserBinding.length >= 32 &&
      boundedText(context.sessionBinding, 256) &&
      context.sessionBinding.length >= 32 &&
      (context.userId === null || boundedText(context.userId, 256)),
    "NAVER_CONTEXT_INVALID",
  );
}

/** Bounded in-memory local verifier, deliberately NOT a deployed state store.
 * Production requires durable atomic consumption + trusted cookie/Auth wiring.
 * Every method is synchronous: callback/continuation consumption has no await
 * gap. Provider responses below are synthetic contract inputs, not login proof. */
export function createNaverLocalBoundary(
  configuration: NaverLocalConfiguration,
  clock: () => number = Date.now,
) {
  const config = validateNaverLocalConfiguration(configuration);
  const flows = new Map<string, Flow>();
  const continuations = new WeakMap<object, Flow>();
  let lastTime = 0;
  function remove(flow: Flow) {
    flows.delete(flow.state);
    if (flow.continuation) continuations.delete(flow.continuation);
  }
  function now() {
    const value = clock();
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > Number.MAX_SAFE_INTEGER - NAVER_LOCAL_CONTRACT.stateLifetimeMs ||
      value < lastTime
    ) {
      for (const flow of flows.values()) remove(flow);
      throw new Error("NAVER_CLOCK_INVALID");
    }
    lastTime = value;
    for (const flow of flows.values()) if (value >= flow.expiresAt) remove(flow);
    return value;
  }
  function boundFlow(flow: Flow | undefined, context: NaverLocalContext, at: number): Flow {
    validateContext(context);
    requireCondition(flow && flows.get(flow.state) === flow, "NAVER_STATE_INVALID_OR_USED");
    requireCondition(
      flow.context.browserBinding === context.browserBinding,
      "NAVER_BROWSER_CHANGED",
    );
    if (
      flow.context.sessionBinding !== context.sessionBinding ||
      flow.context.userId !== context.userId
    ) {
      remove(flow);
      throw new Error("NAVER_ACCOUNT_CHANGED");
    }
    requireCondition(at >= flow.createdAt && at < flow.expiresAt, "NAVER_STATE_INVALID_OR_USED");
    return flow;
  }
  function discardBrowser(context: NaverLocalContext) {
    validateContext(context);
    for (const flow of flows.values())
      if (flow.context.browserBinding === context.browserBinding) remove(flow);
  }
  return Object.freeze({
    begin(context: NaverLocalContext, intent: StartIntent, requestedReturn: string) {
      const at = now();
      validateContext(context);
      requireCondition(intent.confirmed === true, "NAVER_EXPLICIT_INTENT_REQUIRED");
      requireCondition(
        (intent.purpose === "sign_in" && context.userId === null) ||
          (intent.purpose === "link" && context.userId !== null),
        "NAVER_ACCOUNT_INTENT_MISMATCH",
      );
      const returnTo = resolveNaverLocalReturn(requestedReturn);
      const expectedSubject = intent.purpose === "link" ? intent.expectedSubject : undefined;
      requireCondition(
        expectedSubject === undefined || boundedText(expectedSubject, 512),
        "NAVER_SUBJECT_INVALID",
      );
      discardBrowser(context); // starting again invalidates the old tab/callback.
      requireCondition(
        flows.size < NAVER_LOCAL_CONTRACT.maximumPendingFlows,
        "NAVER_LOCAL_CAPACITY",
      );
      const bytes = new Uint8Array(32);
      globalThis.crypto.getRandomValues(bytes);
      const state = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
      requireCondition(!flows.has(state), "NAVER_RANDOM_COLLISION");
      flows.set(state, {
        state,
        context: Object.freeze({ ...context }),
        purpose: intent.purpose,
        expectedSubject,
        returnTo,
        createdAt: at,
        expiresAt: at + NAVER_LOCAL_CONTRACT.stateLifetimeMs,
        phase: "pending",
      });
      const authorization = new URL(NAVER_LOCAL_CONTRACT.authorizationEndpoint);
      authorization.search = new URLSearchParams({
        response_type: "code",
        client_id: config.clientId,
        redirect_uri: config.callbackUrl,
        state,
      }).toString();
      return Object.freeze({
        status: "LOCAL_PLAN_ONLY" as const,
        authorizationUrl: authorization.href,
        expiresAt: at + NAVER_LOCAL_CONTRACT.stateLifetimeMs,
        registryEnabled: false as const,
      });
    },
    callback(callbackUrl: string, context: NaverLocalContext): NaverLocalCallbackResult {
      const at = now();
      const callback = exactUrl(callbackUrl);
      requireCondition(
        `${callback.origin}${callback.pathname}` === config.callbackUrl &&
          callbackUrl.split(/[?#]/, 1)[0] === config.callbackUrl,
        "NAVER_CALLBACK_INVALID",
      );
      const params = callback.searchParams;
      requireCondition(
        [...params.keys()].every((key) =>
          ["state", "code", "error", "error_description"].includes(key),
        ) &&
          [...new Set(params.keys())].every((key) => params.getAll(key).length === 1) &&
          /^[a-f0-9]{64}$/.test(params.get("state") ?? ""),
        "NAVER_CALLBACK_INVALID",
      );
      const flow = boundFlow(flows.get(params.get("state")!), context, at);
      requireCondition(flow.phase === "pending", "NAVER_STATE_INVALID_OR_USED");
      // Once the legitimate browser/account presents a callback, even malformed
      // code/error content burns this attempt; it cannot try a second payload.
      flows.delete(flow.state);
      const code = params.get("code"),
        error = params.get("error");
      requireCondition(
        (!params.has("error_description") || params.has("error")) &&
          params.has("code") !== params.has("error") &&
          (code !== null ? boundedText(code, 2048) : boundedText(error, 128)),
        "NAVER_CALLBACK_INVALID",
      );
      if (error !== null) return { status: "PROVIDER_REJECTED" };
      // access_denied is not necessarily user cancellation (Naver documents
      // unauthenticated/unsupported environments too). Do not infer intent.
      flow.phase = "callback_accepted";
      flows.set(flow.state, flow);
      const continuation = Object.freeze({});
      flow.continuation = continuation;
      continuations.set(continuation, flow);
      return { status: "CALLBACK_ACCEPTED_NO_TOKEN_EXCHANGE", continuation };
    },
    inspectSyntheticProfile(continuation: object, context: NaverLocalContext, payload: unknown) {
      const flow = boundFlow(continuations.get(continuation), context, now());
      requireCondition(flow.phase === "callback_accepted", "NAVER_STATE_INVALID_OR_USED");
      remove(flow);
      const subject = readNaverProfileSubject(payload);
      requireCondition(
        flow.expectedSubject === undefined || subject === flow.expectedSubject,
        "NAVER_SUBJECT_CHANGED",
      );
      return Object.freeze({
        status: "SYNTHETIC_PROFILE_CONTRACT_VALIDATED" as const,
        subject: Object.freeze({ clientId: config.clientId, id: subject }),
        purpose: flow.purpose,
        returnTo: flow.returnTo,
        sessionIssued: false as const,
        identityLinked: false as const,
        externalProviderVerified: false as const,
      });
    },
    cancel(context: NaverLocalContext) {
      discardBrowser(context);
      return { status: "CANCELLED" as const };
    },
    invalidateBrowserSession(context: NaverLocalContext) {
      discardBrowser(context);
    },
  });
}
