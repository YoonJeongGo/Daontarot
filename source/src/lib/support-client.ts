import { useEffect, useRef, useState } from "react";

// Keep only a request UUID and SHA-256 digest in this tab. Inquiry bodies are not
// persisted in browser storage. An unchanged retry after a lost response reuses
// the same UUID, even when the user returns to the form in this tab.
export async function supportRequestId(scope: string, payload: unknown): Promise<string> {
  const serialized = JSON.stringify(payload);
  const id = crypto.randomUUID();
  if (!crypto.subtle) return id;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
  const fingerprint = Array.from(new Uint8Array(digest), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
  const key = `daon:support:request:${scope}`;
  try {
    const old = JSON.parse(sessionStorage.getItem(key) ?? "null") as {
      fingerprint?: string;
      id?: string;
    } | null;
    if (
      old?.fingerprint === fingerprint &&
      typeof old.id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(old.id)
    )
      return old.id;
    sessionStorage.setItem(key, JSON.stringify({ fingerprint, id }));
  } catch {
    /* Private browsing/storage failures do not block a request. */
  }
  return id;
}
export function clearSupportRequest(scope: string) {
  try {
    sessionStorage.removeItem(`daon:support:request:${scope}`);
  } catch {
    /* Storage may be disabled. */
  }
}
export function useSupportMutation(ownerId: string) {
  const active = useRef(true);
  const busy = useRef(false);
  const retry = useRef<{ scope: string; payload: string; id: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const run = async <T>(
    action: string,
    payload: unknown,
    work: (requestId: string) => Promise<T>,
    done: (result: T) => void,
  ) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    setMessage(null);
    const scope = `${ownerId}:${action}`;
    const serialized = JSON.stringify(payload);
    try {
      const id =
        retry.current?.scope === scope && retry.current.payload === serialized
          ? retry.current.id
          : await supportRequestId(scope, payload);
      retry.current = { scope, payload: serialized, id };
      if (!active.current) return;
      const result = await work(id);
      if (!active.current) return;
      retry.current = null;
      clearSupportRequest(scope);
      setMessage("저장했습니다.");
      done(result);
    } catch (cause) {
      if (active.current)
        setError(
          cause instanceof Error && /[가-힣]/.test(cause.message)
            ? cause.message
            : "요청을 처리하지 못했습니다. 입력 내용은 유지됩니다. 다시 시도해 주세요.",
        );
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
    }
  };
  return {
    pending,
    message,
    error,
    run,
    clear: (discardAction?: string) => {
      if (discardAction) {
        const scope = `${ownerId}:${discardAction}`;
        if (retry.current?.scope === scope) retry.current = null;
        clearSupportRequest(scope);
      }
      setError(null);
      setMessage(null);
    },
  };
}
