import { isOwnedAvatarPath } from "./avatar-validation";

type AvatarUrlOptions = {
  value: string;
  userId: string;
  supabaseUrl?: string;
  signPath: (path: string) => Promise<string | null | undefined>;
};

function configuredOrigin(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const localHttp =
      url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return !url.username && !url.password && (url.protocol === "https:" || localHttp)
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

/** Keep provider photos external, but re-sign owned storage URLs left by the
 * previous public bucket. Never use a stored signed URL's expired token. */
export async function resolveAvatarDisplayUrl({
  value,
  userId,
  supabaseUrl,
  signPath,
}: AvatarUrlOptions): Promise<string> {
  const hasControlOrSpace = Array.from(value).some((char) => {
    const code = char.charCodeAt(0);
    return code <= 32 || code === 127;
  });
  if (!value || !userId || value.includes("\\") || hasControlOrSpace) return "";
  let path = value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return "";
    }
    if (url.username || url.password) return "";
    const origin = configuredOrigin(supabaseUrl);
    const storagePath = /^\/storage\/v1\/(?:object|render\/image)(?:\/|$)/i.test(url.pathname);
    if (!storagePath) {
      // A project URL is not an external provider photo. Do not turn malformed
      // storage paths into an unvalidated fallback on the project's origin.
      return url.protocol === "https:" && url.origin !== origin ? value : "";
    }
    if (!origin || url.origin !== origin) return "";
    const match = /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/avatars\/(.+)$/.exec(
      url.pathname,
    );
    if (!match) return "";
    try {
      path = decodeURIComponent(match[1]);
    } catch {
      return "";
    }
  }
  if (!isOwnedAvatarPath(path, userId) || path.endsWith("/")) return "";
  try {
    return (await signPath(path)) ?? "";
  } catch {
    // A missing/deleted object or denied signature must not break profile load.
    return "";
  }
}
