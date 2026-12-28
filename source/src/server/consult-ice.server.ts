import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

const uuid = z.string().uuid();
const active = z.object({
  callId: uuid,
  stage: z.literal("connected"),
  kind: z.enum(["audio", "video"]),
});
const ttlSeconds = 600;
const responseHeaders = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};
function unavailable(status: number) {
  return Response.json({ error: "ICE_UNAVAILABLE" }, { status, headers: responseHeaders });
}

function isRelay(url: string) {
  // Only TURN URLs, with no embedded credentials, paths or arbitrary query parameters.
  const match =
    /^(turns?):(\[[a-f\d:.]+\]|[a-z\d.-]+)(?::([1-9]\d{0,4}))?(?:\?transport=(tcp|udp))?$/i.exec(
      url,
    );
  if (!match || url.length > 320 || Number(match[3]) > 65535) return false;
  if (match[1].toLowerCase() === "turns" && match[4]?.toLowerCase() === "udp") return false;
  return URL.canParse("https://" + match[2]) && !match[2].includes("..");
}

function publicKey(key: string) {
  if (key.startsWith("sb_publishable_")) return true;
  // Legacy projects may use the anon JWT as the publishable key.
  if (!key.startsWith("eyJ")) return false;
  const payload = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"));
  return payload.role === "anon";
}

async function issue(secret: string, urls: string[]) {
  // coturn TURN REST API. Never put a user or booking identifier in the relay logs.
  const username = Math.floor(Date.now() / 1000) + ttlSeconds + ":" + crypto.randomUUID();
  const utf8 = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    utf8.encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, utf8.encode(username));
  const credential = btoa(String.fromCharCode(...new Uint8Array(signature)));
  return Response.json(
    { iceServers: [{ urls, username, credential }] },
    { headers: responseHeaders },
  );
}

export async function handleConsultIce(request: Request) {
  if (request.method !== "GET") return unavailable(405);
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return unavailable(403);
  const bearer = request.headers.get("authorization") ?? "";
  if (!/^Bearer [A-Za-z0-9_.-]+$/.test(bearer)) return unavailable(401);
  const actor = request.headers.get("x-consult-actor");
  const booking = request.headers.get("x-consult-booking");
  const call = request.headers.get("x-consult-call");
  if (![actor, booking, call].every((id) => uuid.safeParse(id).success)) return unavailable(400);

  try {
    const urls = (process.env.CALL_TURN_URLS ?? "").split(",").map((item) => item.trim());
    const secret = process.env.CALL_TURN_SECRET;
    const project = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (
      !secret?.trim() ||
      urls.length > 12 ||
      !urls.every(isRelay) ||
      !project ||
      !key ||
      !publicKey(key)
    )
      return unavailable(503);
    const client = createClient(project, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        headers: { Authorization: bearer },
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
          }),
      },
    });
    const auth = await client.auth.getUser(bearer.slice(7));
    if (auth.error || !auth.data.user) return unavailable(401);
    if (auth.data.user.id !== actor) return unavailable(403);

    // This RPC enforces the caller's paid, started, unexpired booking and membership.
    // Skip signal history. Only the current mutually accepted call may get a ticket.
    const { data, error } = await client.rpc("consult_call", {
      _actor: auth.data.user.id,
      _booking: booking,
      _action: "read",
      _call: call,
      _after: 2147483647,
    });
    const state = active.safeParse(data);
    if (error || !state.success || state.data.callId !== call) return unavailable(403);
    return await issue(secret, urls);
  } catch {
    return unavailable(503);
  }
}
