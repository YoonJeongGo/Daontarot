import { z } from "zod";

export type PublicSharePayload = Readonly<{ url: string; title?: string }>;
export type PublicShareResult =
  | { status: "copied" }
  | { status: "handed-off" }
  | { status: "cancelled" }
  | { status: "unsupported"; url: string }
  | { status: "failed"; url: string };
export type PublicShareAdapter = {
  supported: (payload: PublicSharePayload) => boolean;
  send: (payload: PublicSharePayload) => Promise<void>;
};

function publicOrigin(value: string) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw new Error("UNSAFE_SHARE_ORIGIN");
  return url.origin;
}

/** Build from an allowlist, never from the current page's query, hash or return destination. */
export function eventShareUrl(origin: string, eventId: string, invite?: string) {
  const id = z.string().uuid().parse(eventId);
  const url = new URL(`/events/${id}`, publicOrigin(origin));
  if (invite !== undefined) {
    if (!/^[a-f0-9]{32}$/.test(invite)) throw new Error("INVALID_SHARE_INVITE");
    url.searchParams.set("invite", invite);
  }
  return url.href;
}

export function intentShareUrl(origin: string, kind: "prediction" | "wish", postId: string) {
  const id = z.string().uuid().parse(postId);
  if (kind !== "prediction" && kind !== "wish") throw new Error("INVALID_SHARE_KIND");
  const url = new URL(kind === "prediction" ? "/predictions" : "/wishes", publicOrigin(origin));
  url.searchParams.set("postId", id);
  return url.href;
}

export function videoShareUrl(origin: string, videoId: string) {
  const id = z.string().uuid().parse(videoId);
  return new URL(`/videos/${id}`, publicOrigin(origin)).href;
}

export function clipboardShareAdapter(browser: Navigator): PublicShareAdapter {
  return {
    supported: () => typeof browser.clipboard?.writeText === "function",
    send: ({ url }) => browser.clipboard.writeText(url),
  };
}

export function nativeShareAdapter(browser: Navigator): PublicShareAdapter {
  return {
    supported: (payload) =>
      typeof browser.share === "function" &&
      (typeof browser.canShare !== "function" || browser.canShare(payload)),
    send: (payload) => browser.share(payload),
  };
}

/** A provider hand-off is not proof of delivery, participation or reward. No automatic retry/send. */
export async function runPublicShare(
  adapter: PublicShareAdapter,
  payload: PublicSharePayload,
  mode: "copy" | "share",
): Promise<PublicShareResult> {
  const url = new URL(payload.url);
  publicOrigin(url.href);
  const eventId = /^\/events\/([^/]+)$/.exec(url.pathname)?.[1];
  const videoId = /^\/videos\/([^/]+)$/.exec(url.pathname)?.[1];
  let expected: string;
  if (eventId)
    expected = eventShareUrl(url.origin, eventId, url.searchParams.get("invite") ?? undefined);
  else if (videoId) expected = videoShareUrl(url.origin, videoId);
  else if (url.pathname === "/predictions" || url.pathname === "/wishes")
    expected = intentShareUrl(
      url.origin,
      url.pathname === "/predictions" ? "prediction" : "wish",
      url.searchParams.get("postId") ?? "",
    );
  else throw new Error("UNSAFE_SHARE_URL");
  if (url.href !== expected) throw new Error("UNSAFE_SHARE_URL");
  // Pass only public fields even if a caller supplies an object with extra runtime properties.
  const safe: PublicSharePayload = {
    url: payload.url,
    ...(payload.title ? { title: payload.title } : {}),
  };
  try {
    if (!adapter.supported(safe)) return { status: "unsupported", url: safe.url };
    await adapter.send(safe);
    return { status: mode === "copy" ? "copied" : "handed-off" };
  } catch (error) {
    if (
      mode === "share" &&
      typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "AbortError"
    )
      return { status: "cancelled" };
    return { status: "failed", url: safe.url };
  }
}
