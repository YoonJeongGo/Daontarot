import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { resolveLoginRedirect } from "@/lib/login-redirect";

const COOKIE_NAME = "daon_kakao_browser";
const NONCE_PATTERN = /^[a-f0-9]{64}$/;
const REQUEST_TTL_SECONDS = 600;

// These new RPCs only bootstrap authentication. They never replace the
// authenticated caller for booking/profile authorization. Keep generated types intact.
type OAuthRpcClient = {
  rpc: (
    name: "begin_kakao_oauth" | "consume_kakao_oauth",
    args: { p_state_hash: string; p_browser_hash: string; p_redirect_path?: string },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

type KakaoUser = {
  id?: unknown;
  kakao_account?: {
    email?: unknown;
    is_email_valid?: boolean;
    is_email_verified?: boolean;
    profile?: { nickname?: unknown; profile_image_url?: unknown; thumbnail_image_url?: unknown };
  };
  properties?: { nickname?: unknown; profile_image?: unknown; thumbnail_image?: unknown };
};

function configuredOrigin(request: Request): string | null {
  try {
    const configured = new URL(process.env.KAKAO_OAUTH_ORIGIN ?? "");
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname);
    if (
      configured.username ||
      configured.password ||
      configured.pathname !== "/" ||
      configured.search ||
      configured.hash ||
      !(configured.protocol === "https:" || (local && configured.protocol === "http:")) ||
      configured.origin !== new URL(request.url).origin
    )
      return null;
    return configured.origin;
  } catch {
    return null;
  }
}

function browserCookie(value: string, origin: string, clear = false): string {
  const secure = origin.startsWith("https:");
  // __Host- prevents sibling subdomains from injecting a Domain cookie with a
  // binding chosen by an attacker. Host-prefixed cookies require Path=/.
  return `${secure ? "__Host-" : ""}${COOKIE_NAME}=${value}; Path=/; Max-Age=${clear ? 0 : REQUEST_TTL_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

function readBrowserCookie(request: Request): string | null {
  const name = `${new URL(request.url).protocol === "https:" ? "__Host-" : ""}${COOKIE_NAME}`;
  const matches = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(name.length + 1);
  return NONCE_PATTERN.test(value) ? value : null;
}

function hashNonce(nonce: string): string {
  return createHash("sha256").update(nonce).digest("hex");
}

function redirect(location: string, cookie?: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
}

function configurationFailure(): Response {
  return redirect("/login?kakao_error=oauth_unavailable&kakao_stage=config");
}

async function fail(
  origin: string,
  code: string,
  stage: string,
  httpStatus?: number,
): Promise<Response> {
  // Never retain provider bodies, codes, token payloads, email, user agents,
  // IP addresses, or Referer (which may itself contain an OAuth code).
  console.error("[kakao] login failed", { code, stage, ...(httpStatus ? { httpStatus } : {}) });
  let reference: string | null = null;
  try {
    const { data } = await supabaseAdmin
      .from("kakao_login_errors")
      .insert({
        stage,
        code,
        message: null,
        detail: httpStatus ? { http_status: httpStatus } : {},
        user_agent: null,
        ip: null,
        referer: null,
      })
      .select("id")
      .maybeSingle();
    if (typeof data?.id === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(data.id)) reference = data.id;
  } catch {
    // A missing error store cannot leak the exception or break safe failure.
  }
  const params = new URLSearchParams({ kakao_error: code, kakao_stage: stage });
  if (reference) params.set("kakao_ref", reference);
  return redirect(`${origin}/login?${params}`, browserCookie("", origin, true));
}

export async function handleKakaoStart(request: Request): Promise<Response> {
  const origin = configuredOrigin(request);
  if (!origin) return configurationFailure();
  const clientId = process.env.KAKAO_REST_API_KEY;
  if (!clientId) return fail(origin, "missing_client_id", "config");
  const url = new URL(request.url);
  const flow = url.searchParams.get("flow");
  if ((flow !== null && flow !== "qr") || url.searchParams.getAll("flow").length > 1)
    return fail(origin, "invalid_state", "authorize");
  const path = resolveLoginRedirect(url.searchParams.get("redirectTo"));
  if (!path || url.searchParams.getAll("redirectTo").length > 1)
    return fail(origin, "invalid_state", "authorize");
  const state = randomBytes(32).toString("hex");
  const browser = randomBytes(32).toString("hex");
  try {
    const { error } = await (supabaseAdmin as unknown as OAuthRpcClient).rpc("begin_kakao_oauth", {
      p_state_hash: hashNonce(state),
      p_browser_hash: hashNonce(browser),
      p_redirect_path: path,
    });
    if (error) return fail(origin, "oauth_unavailable", "config");
  } catch {
    return fail(origin, "oauth_unavailable", "config");
  }
  const authorize = new URL("https://kauth.kakao.com/oauth/authorize");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", `${origin}/api/public/auth/kakao/callback`);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "profile_nickname,profile_image,account_email");
  authorize.searchParams.set("state", state);
  // Kakao staff REST guidance: https://devtalk.kakao.com/t/sdk-qr/146595
  // The official page renders its QR; we never encode our callback/state in a home-made QR.
  if (flow === "qr") authorize.searchParams.set("prompt", "qr_login");
  return redirect(authorize.toString(), browserCookie(browser, origin));
}

function providerId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value)) return value;
  return null;
}

function profileText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : fallback;
}

function profileImage(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function safeMagicLink(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    const auth = new URL(process.env.SUPABASE_URL ?? "");
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(auth.hostname);
    return (
      url.origin === auth.origin &&
      !url.username &&
      !url.password &&
      (url.protocol === "https:" || (local && url.protocol === "http:")) &&
      url.pathname === "/auth/v1/verify"
    );
  } catch {
    return false;
  }
}

export async function handleKakaoCallback(request: Request): Promise<Response> {
  const origin = configuredOrigin(request);
  if (!origin) return configurationFailure();
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const browser = readBrowserCookie(request);
  if (
    !state ||
    !NONCE_PATTERN.test(state) ||
    !browser ||
    url.searchParams.getAll("state").length !== 1
  ) {
    return fail(origin, "invalid_state", "authorize");
  }
  let path: string | null;
  try {
    // Atomic DELETE ... RETURNING makes this single-use across server instances.
    const { data, error } = await (supabaseAdmin as unknown as OAuthRpcClient).rpc(
      "consume_kakao_oauth",
      {
        p_state_hash: hashNonce(state),
        p_browser_hash: hashNonce(browser),
      },
    );
    if (error) return fail(origin, "oauth_unavailable", "config");
    path = typeof data === "string" ? resolveLoginRedirect(data) : null;
    if (!path) return fail(origin, "invalid_state", "authorize");
  } catch {
    return fail(origin, "oauth_unavailable", "config");
  }
  const code = url.searchParams.get("code");
  if (
    url.searchParams.has("error") ||
    !code ||
    code.length > 2048 ||
    url.searchParams.getAll("code").length !== 1
  ) {
    return fail(origin, "missing_code", "authorize");
  }
  const clientId = process.env.KAKAO_REST_API_KEY;
  if (!clientId) return fail(origin, "missing_client_id", "config");
  let stage = "token_exchange";
  try {
    const clientSecret = process.env.KAKAO_CLIENT_SECRET;
    const tokenRes = await fetch("https://kauth.kakao.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: `${origin}/api/public/auth/kakao/callback`,
        code,
        ...(clientSecret ? { client_secret: clientSecret } : {}),
      }),
    });
    if (!tokenRes.ok) return fail(origin, "token_exchange_failed", stage, tokenRes.status);
    const token: unknown = await tokenRes.json();
    const accessToken =
      token && typeof token === "object" && "access_token" in token ? token.access_token : null;
    if (typeof accessToken !== "string" || !accessToken)
      return fail(origin, "no_access_token", stage);
    stage = "user_info";
    const meRes = await fetch("https://kapi.kakao.com/v2/user/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!meRes.ok) return fail(origin, "user_me_failed", stage, meRes.status);
    const me = (await meRes.json()) as KakaoUser;
    const kakaoId = providerId(me?.id);
    if (!kakaoId) return fail(origin, "invalid_provider_identity", stage);
    // Email is never an identity key or a confirmed Auth address, even when
    // verified by Kakao: consent/addresses can change without changing the ID.
    const emailVerified =
      me.kakao_account?.is_email_valid === true &&
      me.kakao_account?.is_email_verified === true &&
      typeof me.kakao_account.email === "string";
    const nickname = profileText(
      me.kakao_account?.profile?.nickname ?? me.properties?.nickname,
      `카카오${kakaoId.slice(-4)}`,
    );
    const avatarUrl = profileImage(
      me.kakao_account?.profile?.profile_image_url ??
        me.properties?.profile_image ??
        me.kakao_account?.profile?.thumbnail_image_url,
    );
    stage = "create_user";
    const { data: existing, error: lookupError } = await supabaseAdmin
      .from("profiles")
      .select("user_id")
      .eq("kakao_id", kakaoId)
      .maybeSingle();
    if (lookupError) return fail(origin, "account_lookup_failed", stage);
    let user;
    if (existing?.user_id) {
      const { data, error } = await supabaseAdmin.auth.admin.getUserById(existing.user_id);
      if (error || !data.user || data.user.id !== existing.user_id)
        return fail(origin, "account_lookup_failed", stage);
      // Writable historical user_metadata/profiles are not a trusted binding.
      if (data.user.app_metadata?.kakao_id !== kakaoId)
        return fail(origin, "account_link_review_required", stage);
      user = data.user;
    } else {
      const { data, error } = await supabaseAdmin.auth.admin.createUser({
        email: `kakao_${kakaoId}@users.invalid`,
        email_confirm: true,
        app_metadata: { kakao_id: kakaoId },
        user_metadata: {
          provider: "kakao",
          nickname,
          avatar_url: avatarUrl,
          kakao_email_verified: emailVerified,
        },
      });
      if (error || !data.user || data.user.app_metadata?.kakao_id !== kakaoId)
        return fail(origin, "create_user_failed", stage);
      user = data.user;
    }
    if (!user.email) return fail(origin, "account_link_review_required", stage);
    stage = "profile_update";
    // Authentication must not replace or clear the user's chosen photo. Omit
    // the column entirely so a concurrent verified upload is preserved too.
    const { data: updated, error: profileError } = await supabaseAdmin
      .from("profiles")
      .update({ kakao_id: kakaoId, nickname, display_name: nickname })
      .eq("user_id", user.id)
      .select("user_id");
    if (profileError || updated?.length !== 1 || updated[0].user_id !== user.id)
      return fail(origin, "profile_update_failed", stage);
    stage = "magiclink";
    const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: user.email,
      options: { redirectTo: `${origin}${path}` },
    });
    // Verify generated session identity too, closing email-reassignment races.
    if (linkError || link?.user?.id !== user.id || !safeMagicLink(link?.properties?.action_link))
      return fail(origin, "magiclink_failed", stage);
    return redirect(link.properties.action_link, browserCookie("", origin, true));
  } catch {
    return fail(origin, "oauth_request_failed", stage);
  }
}
