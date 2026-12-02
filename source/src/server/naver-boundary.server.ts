import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { NAVER_LOCAL_CONTRACT, resolveNaverLocalReturn } from "@/lib/naver-connection";

// This server boundary cannot exchange codes, accept profiles, create identities,
// issue sessions or enable the provider registry. Its only network target is the
// explicitly configured isolated Supabase Auth/Data API.
export const NAVER_BOUNDARY_VERSION = "naver-boundary-v1";
export const NAVER_BOUNDARY_API_PATH = "/api/public/auth/naver-boundary";
const cookieName = "daon_naver_boundary_browser";
const hex = /^[a-f0-9]{64}$/;
const uuid = z.string().uuid();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
type Config = {
  appOrigin: string;
  supabaseOrigin: string;
  publishableKey: string;
  signingKey: string;
};
export type NaverBoundaryCaller = {
  userId: string | null;
  sessionId: string | null;
  token: string | null;
};
export type NaverBoundaryPayload = {
  version: typeof NAVER_BOUNDARY_VERSION;
  action: "begin" | "consume" | "status" | "cancel";
  issuedAt: number;
  stateHash: string;
  browserHash: string;
  sessionHash: string;
  userId: string | null;
  sessionId: string | null;
  purpose?: "sign_in" | "link";
  returnTo?: string;
  callbackKind?: "code" | "error" | "invalid";
};
type ActionResult = { status: string; expiresAt?: string; purpose?: string; returnTo?: string };
type Dependencies = {
  config: Config;
  verifyCaller: (request: Request) => Promise<NaverBoundaryCaller>;
  action: (payload: NaverBoundaryPayload, caller: NaverBoundaryCaller) => Promise<ActionResult>;
};
function loopbackOrigin(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("NAVER_BOUNDARY_CONFIGURATION");
  return url.origin;
}
export function naverBoundaryConfig(env: Record<string, string | undefined>): Config | null {
  try {
    if (env.DAON_NAVER_BOUNDARY_MODE !== "isolated-disabled-provider") return null;
    const appOrigin = loopbackOrigin(env.DAON_NAVER_BOUNDARY_APP_ORIGIN ?? "");
    const supabaseOrigin = loopbackOrigin(env.SUPABASE_URL ?? "");
    const publishableKey = env.SUPABASE_PUBLISHABLE_KEY ?? "";
    const signingKey = env.DAON_NAVER_BOUNDARY_SIGNING_KEY ?? "";
    if (!hex.test(signingKey) || !publishableKey || publishableKey.startsWith("sb_secret_"))
      return null;
    if (!publishableKey.startsWith("sb_publishable_")) {
      const claims = JSON.parse(
        Buffer.from(publishableKey.split(".")[1], "base64url").toString("utf8"),
      );
      if (claims.role !== "anon") return null;
    }
    return { appOrigin, supabaseOrigin, publishableKey, signingKey };
  } catch {
    return null;
  }
}
function signature(message: string, config: Config) {
  return createHmac("sha256", Buffer.from(config.signingKey, "hex")).update(message).digest("hex");
}
function readBrowser(request: Request, config: Config) {
  const cookies = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(cookieName + "="));
  if (cookies.length !== 1) return null;
  const parts = cookies[0].slice(cookieName.length + 1).split(".");
  if (parts.length !== 2 || !hex.test(parts[0]) || !hex.test(parts[1])) return null;
  const expected = signature(
    `cookie:${NAVER_BOUNDARY_VERSION}:${config.appOrigin}:${parts[0]}`,
    config,
  );
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(parts[1], "hex"))
    ? parts[0]
    : null;
}
function browserCookie(browser: string, config: Config) {
  const signed = signature(
    `cookie:${NAVER_BOUNDARY_VERSION}:${config.appOrigin}:${browser}`,
    config,
  );
  return `${cookieName}=${browser}.${signed}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${NAVER_LOCAL_CONTRACT.stateLifetimeMs / 1000}`;
}
function json(value: unknown, status = 200, cookie?: string) {
  return Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
}
function response(result: ActionResult, state?: string, cookie?: string) {
  const status =
    result.status === "INVALID_OR_USED" ? 409 : result.status === "LIMITED" ? 429 : 200;
  return json(
    {
      ...result,
      ...(state ? { state } : {}),
      providerEnabled: false,
      sessionIssued: false,
      identityLinked: false,
    },
    status,
    cookie,
  );
}
const invalid = () => json({ status: "invalid", providerEnabled: false }, 400);
const disabled = () =>
  json(
    { status: "disabled", providerEnabled: false, sessionIssued: false, identityLinked: false },
    503,
  );
const beginSchema = z
  .object({
    action: z.literal("begin"),
    purpose: z.enum(["sign_in", "link"]),
    confirmed: z.literal(true),
    returnTo: z.enum(["/mypage", "/account-settings"]),
  })
  .strict();
const existingSchema = z
  .object({ action: z.enum(["status", "cancel"]), state: z.string().regex(hex) })
  .strict();
function boundedCode(value: string | null, maximum: number) {
  return (
    value !== null &&
    value.length > 0 &&
    value.length <= maximum &&
    !/\s/.test(value) &&
    ![...value].some(
      (character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
    )
  );
}
function callbackInput(request: Request, config: Config) {
  const url = new URL(request.url);
  if (
    `${url.origin}${url.pathname}` !== `${config.appOrigin}${NAVER_LOCAL_CONTRACT.callbackPath}` ||
    url.hash ||
    /[\\\s]/.test(request.url)
  )
    return null;
  const params = url.searchParams;
  if (
    [...params.keys()].some(
      (key) => !["state", "code", "error", "error_description"].includes(key),
    ) ||
    [...new Set(params.keys())].some((key) => params.getAll(key).length !== 1) ||
    !hex.test(params.get("state") ?? "")
  )
    return null;
  const kind =
    params.has("code") !== params.has("error") &&
    (!params.has("error_description") || params.has("error")) &&
    (params.has("code")
      ? boundedCode(params.get("code"), 2048)
      : boundedCode(params.get("error"), 128))
      ? params.has("code")
        ? "code"
        : "error"
      : "invalid";
  return { state: params.get("state")!, kind: kind as "code" | "error" | "invalid" };
}
export function createNaverBoundaryHandlers(deps: Dependencies) {
  const { config } = deps;
  function originAllowed(request: Request, requireOrigin: boolean) {
    const url = new URL(request.url);
    return (
      url.origin === config.appOrigin &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "") &&
      (requireOrigin
        ? request.headers.get("origin") === config.appOrigin
        : !request.headers.has("origin") || request.headers.get("origin") === config.appOrigin)
    );
  }
  async function bound(request: Request, action: NaverBoundaryPayload["action"], state: string) {
    const browser = readBrowser(request, config);
    if (!browser) throw new Error("NAVER_BROWSER_INVALID");
    const caller = await deps.verifyCaller(request);
    if (
      (caller.userId === null) !== (caller.sessionId === null) ||
      (caller.userId !== null &&
        (!uuid.safeParse(caller.userId).success || !uuid.safeParse(caller.sessionId).success))
    )
      throw new Error("NAVER_CALLER_INVALID");
    return {
      browser,
      caller,
      payload: {
        version: NAVER_BOUNDARY_VERSION,
        action,
        issuedAt: Date.now(),
        stateHash: hash(state),
        browserHash: hash(browser),
        sessionHash: hash(
          caller.sessionId
            ? `user:${caller.userId}:session:${caller.sessionId}`
            : `anonymous:${browser}`,
        ),
        userId: caller.userId,
        sessionId: caller.sessionId,
      } satisfies NaverBoundaryPayload,
    };
  }
  return {
    async request(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        if (
          !originAllowed(request, request.method !== "GET") ||
          url.pathname !== NAVER_BOUNDARY_API_PATH ||
          url.search
        )
          return invalid();
        if (request.method === "GET") {
          await deps.verifyCaller(request);
          const browser = readBrowser(request, config) ?? randomBytes(32).toString("hex");
          return json(
            {
              status: "local_boundary_only",
              providerEnabled: false,
              sessionIssued: false,
              identityLinked: false,
            },
            200,
            browserCookie(browser, config),
          );
        }
        if (
          request.method !== "POST" ||
          request.headers.get("content-type")?.split(";")[0].trim() !== "application/json" ||
          Number(request.headers.get("content-length") ?? 0) > 2048
        )
          return invalid();
        const text = await request.text();
        if (text.length > 2048) return invalid();
        const input: unknown = JSON.parse(text);
        const begin = beginSchema.safeParse(input);
        if (begin.success) {
          const state = randomBytes(32).toString("hex");
          const { browser, caller, payload } = await bound(request, "begin", state);
          if ((begin.data.purpose === "sign_in") !== (caller.userId === null)) return invalid();
          const result = await deps.action(
            {
              ...payload,
              purpose: begin.data.purpose,
              returnTo: resolveNaverLocalReturn(begin.data.returnTo),
            },
            caller,
          );
          return response(
            result,
            result.status === "PENDING_LOCAL_BOUNDARY_ONLY" ? state : undefined,
            // A newly admitted state receives its full browser lifetime even
            // when bootstrap happened earlier. Other actions never extend it.
            result.status === "PENDING_LOCAL_BOUNDARY_ONLY"
              ? browserCookie(browser, config)
              : undefined,
          );
        }
        const existing = existingSchema.safeParse(input);
        if (!existing.success) return invalid();
        const { caller, payload } = await bound(request, existing.data.action, existing.data.state);
        return response(await deps.action(payload, caller));
      } catch {
        return disabled(); // Fail closed on absent key/store/Auth; never expose tokens or SQL errors.
      }
    },
    async callback(request: Request): Promise<Response> {
      try {
        // External OAuth navigation remains disabled. A future provider activation
        // must deliberately add the browser-to-server completion transport.
        if (
          request.method !== "POST" ||
          !originAllowed(request, true) ||
          (await request.text()) !== ""
        )
          return invalid();
        const callback = callbackInput(request, config);
        if (!callback) return invalid();
        const { caller, payload } = await bound(request, "consume", callback.state);
        return response(await deps.action({ ...payload, callbackKind: callback.kind }, caller));
      } catch {
        return disabled();
      }
    },
  };
}
function runtime() {
  const config = naverBoundaryConfig(process.env);
  if (!config) return null;
  const client = (token: string | null) =>
    createClient(config.supabaseOrigin, config.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
        fetch: (input, init) => {
          const url = new URL(
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
          );
          if (
            url.origin !== config.supabaseOrigin ||
            !["/auth/v1/user", "/rest/v1/rpc/naver_boundary_action"].includes(url.pathname)
          )
            return Promise.reject(new Error("NAVER_NETWORK_DENIED"));
          return fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
        },
      },
    });
  return createNaverBoundaryHandlers({
    config,
    async verifyCaller(request) {
      const authorization = request.headers.get("authorization");
      if (authorization === null) return { userId: null, sessionId: null, token: null };
      if (!/^Bearer [A-Za-z0-9_.-]+$/.test(authorization)) throw new Error("NAVER_CALLER_INVALID");
      const token = authorization.slice(7);
      const { data, error } = await client(token).auth.getUser(token);
      if (error || !data.user) throw new Error("NAVER_CALLER_INVALID");
      // Decode only after Auth has authenticated this exact token; raw claims are
      // never accepted as verification. SQL additionally checks the live session.
      const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
      if (
        claims.sub !== data.user.id ||
        claims.role !== "authenticated" ||
        !uuid.safeParse(claims.session_id).success ||
        !Number.isFinite(claims.exp) ||
        claims.exp * 1000 <= Date.now()
      )
        throw new Error("NAVER_CALLER_INVALID");
      return { userId: data.user.id, sessionId: claims.session_id, token };
    },
    async action(payload, caller) {
      const serialized = JSON.stringify(payload);
      const { data, error } = await client(caller.token).rpc("naver_boundary_action", {
        p_payload: serialized,
        p_signature: signature(`action:${NAVER_BOUNDARY_VERSION}:${serialized}`, config),
      });
      if (error || !data || typeof data !== "object" || typeof data.status !== "string")
        throw new Error("NAVER_STORE_UNAVAILABLE");
      return data as ActionResult;
    },
  });
}
export async function handleNaverBoundaryRequest(request: Request) {
  return runtime()?.request(request) ?? disabled();
}
export async function handleNaverBoundaryCallback(request: Request) {
  return runtime()?.callback(request) ?? disabled();
}
