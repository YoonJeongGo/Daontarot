// Imported only by the owned local Vite process. This protects global fetch;
// it is not a Windows firewall and does not claim to intercept raw sockets.
const allow = new Set([process.env.DAON_LOCAL_APP_ORIGIN, process.env.DAON_LOCAL_API_ORIGIN]);
for (const value of allow) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.origin !== value ||
    url.username ||
    url.password
  )
    throw Error("LOCAL_FETCH_GUARD_INVALID_ORIGIN");
}
const actualFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const raw = typeof input === "string" || input instanceof URL ? input.toString() : input.url;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error("LOCAL_FETCH_GUARD_INVALID_URL");
  }
  if (!allow.has(url.origin)) throw Error("LOCAL_FETCH_GUARD_BLOCKED_NONLOCAL_TARGET");
  // Redirects could otherwise leave the approved origin after the first check.
  return actualFetch(input, { ...init, redirect: "error" });
};
