import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  recoveryCompleteSchema,
  recoveryRequestSchema,
  recoveryTrialPolicy,
} from "@/lib/recovery-request";
import { createRecoveryLedger, type RecoveryProvider } from "./recovery-request-core";
import { createPostgresRecoveryStore, unavailableRecoveryStore } from "./recovery-request-store";

const cookieName = "daon_local_recovery_browser";
const noncePattern = /^[a-f0-9]{64}$/;
type LocalConfig = { appOrigin: string; authOrigin: string; publishableKey: string };
export function localRecoveryConfig(env: Record<string, string | undefined>): LocalConfig | null {
  if (
    env.DAON_RECOVERY_MODE !== "isolated-sink" ||
    env.DAON_RECOVERY_LOCAL_SINK_VERIFIED !== recoveryTrialPolicy.version
  )
    return null;
  return localRecoveryTarget(env);
}
function localRecoveryTarget(env: Record<string, string | undefined>): LocalConfig | null {
  try {
    const app = new URL(env.DAON_RECOVERY_APP_ORIGIN ?? "");
    const auth = new URL(env.SUPABASE_URL ?? "");
    for (const url of [app, auth])
      if (!isLoopbackOrigin(url) || url.pathname !== "/" || url.search || url.hash) return null;
    const key = env.SUPABASE_PUBLISHABLE_KEY ?? "";
    if (!key || key.startsWith("sb_secret_")) return null;
    if (!key.startsWith("sb_publishable_")) {
      const claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"));
      if (claims.role !== "anon") return null;
    }
    return { appOrigin: app.origin, authOrigin: auth.origin, publishableKey: key };
  } catch {
    return null;
  }
}
function isLoopbackOrigin(url: URL) {
  return (
    !url.username &&
    !url.password &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  );
}
export function createSupabaseRecoveryProvider(config: LocalConfig): RecoveryProvider {
  const storage = new Map<string, string>(),
    controller = new AbortController();
  let forgotten = false;
  const client = createClient(config.authOrigin, config.publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: "pkce",
      storageKey: `daon-recovery-${randomBytes(16).toString("hex")}`,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => {
          if (forgotten) throw Error("RECOVERY_SESSION_DISCARDED");
          storage.set(key, value);
        },
        removeItem: (key) => {
          storage.delete(key);
        },
      },
    },
    global: {
      fetch: (input, init) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.origin !== config.authOrigin || !url.pathname.startsWith("/auth/v1/"))
          return Promise.reject(new Error("RECOVERY_TARGET_DENIED"));
        return fetch(input, {
          ...init,
          redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
      },
    },
  });
  const verifiedUser = async () => {
    if (forgotten) return null;
    const { data, error } = await client.auth.getUser();
    return !forgotten && !error && data.user?.email
      ? { id: data.user.id, email: data.user.email }
      : null;
  };
  return {
    async request(email, redirectTo) {
      if (forgotten) return "failed";
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      // Never disclose address-specific provider errors. Accepted means only that this request was
      // handled; delivery remains unconfirmed. Transport failures have a separate generic result.
      return error &&
        (error.name === "AuthRetryableFetchError" || error.name === "AuthUnknownError")
        ? "failed"
        : "accepted";
    },
    async exchange(code) {
      if (forgotten) return null;
      const { error } = await client.auth.exchangeCodeForSession(code);
      return error ? null : verifiedUser();
    },
    verify: verifiedUser,
    async updatePassword(password) {
      if (forgotten) return false;
      return !(await client.auth.updateUser({ password })).error;
    },
    forget() {
      forgotten = true;
      controller.abort();
      storage.clear();
    },
  };
}
type Ledger = ReturnType<typeof createRecoveryLedger>;
export function recoveryLedgerConfiguration(env: Record<string, string | undefined>) {
  const bindingKey = env.DAON_RECOVERY_SIGNING_KEY;
  if (!bindingKey || !/^[0-9a-f]{64}$/.test(bindingKey)) return null;
  // The durable store can be enabled while delivery remains explicitly disabled.
  const base = localRecoveryTarget(env);
  return base ? { ...base, bindingKey } : null;
}
let live:
  | {
      config: LocalConfig | null;
      ledger: Ledger;
      ledgerConfigured: boolean;
      timer: ReturnType<typeof setInterval>;
    }
  | undefined;
function runtime() {
  if (!live) {
    const config = localRecoveryConfig(process.env);
    const durable = recoveryLedgerConfiguration(process.env);
    let store = unavailableRecoveryStore();
    if (durable) {
      const client = createClient(durable.authOrigin, durable.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: {
          fetch: (input, init) => {
            const url = new URL(
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
            );
            if (
              url.origin !== durable.authOrigin ||
              url.pathname !== "/rest/v1/rpc/recovery_ledger_gateway"
            )
              return Promise.reject(Error("RECOVERY_STORE_TARGET_DENIED"));
            return fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(5_000) });
          },
        },
      });
      store = createPostgresRecoveryStore(client, durable.bindingKey);
    }
    const ledger = createRecoveryLedger({
      store,
      bindingKey: durable?.bindingKey ?? null,
      enabled: () => config !== null,
      createProvider: () => {
        if (!config) throw new Error("RECOVERY_DISABLED");
        return createSupabaseRecoveryProvider(config);
      },
    });
    const timer = setInterval(() => {
      void ledger.sweep();
    }, 5_000);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    live = { config, ledger, ledgerConfigured: durable !== null, timer };
  }
  return live;
}
function readBrowser(request: Request) {
  const values = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  if (values.length !== 1) return null;
  const value = values[0].slice(cookieName.length + 1);
  return noncePattern.test(value) ? value : null;
}
function response(data: unknown, status = 200, browser?: string) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...(browser
        ? {
            "Set-Cookie": `${cookieName}=${browser}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${recoveryTrialPolicy.retentionMs / 1000}`,
          }
        : {}),
    },
  });
}
const invalid = () =>
  response(
    { status: "invalid", delivery: "unconfirmed", policyVersion: recoveryTrialPolicy.version },
    400,
  );
function requestOrigin(request: Request, config: LocalConfig | null) {
  const url = new URL(request.url);
  return isLoopbackOrigin(url) && (!config || config.appOrigin === url.origin) ? url.origin : null;
}

export async function handleRecoveryRequest(
  request: Request,
  current: { config: LocalConfig | null; ledger: Ledger; ledgerConfigured?: boolean } = runtime(),
): Promise<Response> {
  const origin = requestOrigin(request, current.config);
  if (!origin)
    return response(
      { status: "disabled", delivery: "unconfirmed", policyVersion: recoveryTrialPolicy.version },
      503,
    );
  const url = new URL(request.url),
    browser = readBrowser(request);
  if (request.method === "GET") {
    const id = url.searchParams.get("requestId");
    if (id !== null) {
      if (
        !browser ||
        !z.string().uuid().safeParse(id).success ||
        url.searchParams.getAll("requestId").length !== 1 ||
        [...url.searchParams.keys()].some((key) => key !== "requestId")
      )
        return invalid();
      return response({ status: await current.ledger.status(id, browser) });
    }
    if (url.search) return invalid();
    return response(
      {
        enabled: current.config !== null && current.ledgerConfigured !== false,
        method: "email",
        policyVersion: recoveryTrialPolicy.version,
      },
      200,
      browser ?? randomBytes(32).toString("hex"),
    );
  }
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== origin ||
    !browser ||
    request.headers.has("authorization") ||
    url.search ||
    request.headers.get("content-type")?.split(";")[0].trim() !== "application/json"
  )
    return invalid();
  try {
    if (Number(request.headers.get("content-length") ?? 0) > 2048) return invalid();
    const text = await request.text();
    if (text.length > 2048) return invalid();
    const input: unknown = JSON.parse(text);
    const complete = recoveryCompleteSchema.safeParse(input);
    if (complete.success)
      return response({
        status: await current.ledger.complete(
          complete.data.requestId,
          browser,
          complete.data.password,
        ),
      });
    const parsed = recoveryRequestSchema.safeParse(input);
    if (!parsed.success) return invalid();
    const callback = new URL("/api/public/auth/recovery/callback", origin);
    callback.searchParams.set("requestId", parsed.data.requestId);
    return response(
      await current.ledger.request(
        parsed.data.requestId,
        browser,
        parsed.data.email,
        callback.href,
      ),
    );
  } catch {
    return response(
      { status: "failed", delivery: "unconfirmed", policyVersion: recoveryTrialPolicy.version },
      503,
    );
  }
}

export async function handleRecoveryCallback(
  request: Request,
  current: { config: LocalConfig | null; ledger: Ledger } = runtime(),
): Promise<Response> {
  const origin = requestOrigin(request, current.config),
    browser = readBrowser(request),
    url = new URL(request.url);
  const id = url.searchParams.get("requestId"),
    code = url.searchParams.get("code");
  let status: "ready" | "expired" | "used" | "invalid" | "retry" | "uncertain" = "invalid";
  if (
    request.method === "GET" &&
    origin &&
    browser &&
    id &&
    z.string().uuid().safeParse(id).success &&
    code &&
    code.length <= 4096 &&
    /^[a-zA-Z0-9._~-]+$/.test(code) &&
    [...url.searchParams.keys()].length === 2 &&
    url.searchParams.getAll("requestId").length === 1 &&
    url.searchParams.getAll("code").length === 1
  )
    status = await current.ledger.consume(id, browser, code);
  return new Response(null, {
    status: 303,
    headers: {
      Location:
        status === "ready" || status === "retry" || status === "uncertain"
          ? `/reset-password?recovery=${id}`
          : `/reset-password?err=${status}`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
