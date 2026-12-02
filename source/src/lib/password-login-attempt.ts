// Cancellation is enforced before the existing Auth SDK persists its session,
// not only before React updates. No credentials or tokens are persisted by this coordinator.
type Attempt = { controller: AbortController; token?: string; committed: boolean };
let current: Attempt | undefined;
const aborted = () => new DOMException("Login cancelled", "AbortError");
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export async function runPasswordLogin<T>(
  signal: AbortSignal | undefined,
  action: () => Promise<T>,
) {
  if (current) throw new Error("LOGIN_PENDING");
  const attempt: Attempt = { controller: new AbortController(), committed: false };
  const cancel = () => {
    if (!attempt.committed) attempt.controller.abort();
  };
  current = attempt;
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    if (attempt.controller.signal.aborted) throw aborted();
    return await action();
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (current === attempt) current = undefined;
    attempt.token = undefined;
  }
}

export function cancelPasswordLogin(nextAccessToken?: string) {
  // A different account supersedes even an accepted write whose asynchronous
  // storage acknowledgement is pending. Its older SIGNED_IN must not follow.
  if (current && (!nextAccessToken || nextAccessToken !== current.token))
    current.controller.abort();
}

export function isCancelledPasswordSession(accessToken?: string): boolean {
  return Boolean(
    accessToken && current?.token === accessToken && current.controller.signal.aborted,
  );
}

export function passwordLoginFetch(
  origin: string,
  transport: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const attempt = current;
    if (
      !attempt ||
      url.origin !== origin ||
      !url.pathname.endsWith("/auth/v1/token") ||
      url.searchParams.get("grant_type") !== "password"
    )
      return transport(input, init);
    const signal = attempt.controller.signal;
    if (signal.aborted) throw aborted();
    const response = await abortable(
      transport(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      }),
      signal,
    );
    if (signal.aborted) throw aborted();
    // The SDK reads json before _saveSession. Check after body delivery too,
    // including transports that ignore abort after response headers arrived.
    return new Proxy(response, {
      get(target, key) {
        if (key === "json")
          return async () => {
            const data = await abortable(target.json(), signal);
            if (signal.aborted) throw aborted();
            if (response.ok && typeof data?.access_token === "string")
              attempt.token = data.access_token;
            return data;
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}

type Storage = {
  getItem: (key: string) => string | null | Promise<string | null>;
  setItem: (key: string, value: string) => void | Promise<void>;
  removeItem: (key: string) => void | Promise<void>;
};
export function passwordLoginStorage(storage: Storage | undefined): Storage | undefined {
  if (!storage) return undefined;
  return {
    getItem: (key) => storage.getItem(key),
    removeItem: (key) => storage.removeItem(key),
    setItem(key, value) {
      let token: unknown;
      try {
        token = JSON.parse(value)?.access_token;
      } catch {
        /* non-session SDK metadata */
      }
      const attempt = current;
      if (attempt?.token && token === attempt.token) {
        if (attempt.controller.signal.aborted) throw aborted();
        // Acceptance boundary: synchronous storage invocation, before SDK
        // SIGNED_IN. Cancelling an already accepted login is a separate logout.
        attempt.committed = true;
      }
      const result = storage.setItem(key, value);
      if (attempt?.token && token === attempt.token)
        return Promise.resolve(result).then(() => {
          if (attempt.controller.signal.aborted) throw aborted();
        });
      return result;
    },
  };
}
