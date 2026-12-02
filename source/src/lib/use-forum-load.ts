import { useCallback, useEffect, useRef, useState } from "react";
import { safeForumReadError } from "./forum-feedback";

/** Refresh public/read-only forum data without temporarily unmounting editors.
 * Account/resource key changes still mask old data synchronously; rejected reads
 * remove it. Editor drafts live outside the fetched-data branch. */
export function useForumLoad<T>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  listen = true,
  errorMessage: (error: unknown) => string = safeForumReadError,
) {
  const currentLoader = useRef(loader);
  currentLoader.current = loader;
  const currentErrorMessage = useRef(errorMessage);
  currentErrorMessage.current = errorMessage;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    data: T | null;
    loading: boolean;
    error: string | null;
  }>({ key, data: null, loading: enabled, error: null });
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState((old) => ({
      key,
      data: old.key === key ? old.data : null,
      loading: true,
      error: null,
    }));
    Promise.resolve()
      .then(() => currentLoader.current())
      .then((data) => {
        if (data == null) throw new Error("Unavailable response");
        if (active) setState({ key, data, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (active)
          setState({
            key,
            data: null,
            loading: false,
            error: currentErrorMessage.current(error),
          });
      });
    return () => {
      active = false;
    };
  }, [key, enabled, revision]);
  useEffect(() => {
    if (!enabled || !listen) return;
    window.addEventListener("daon:community-changed", reload);
    window.addEventListener("focus", reload);
    const channel =
      typeof BroadcastChannel === "function" ? new BroadcastChannel("daon-community") : null;
    if (channel)
      channel.onmessage = (event) => {
        if (event.data === "changed") reload();
      };
    return () => {
      window.removeEventListener("daon:community-changed", reload);
      window.removeEventListener("focus", reload);
      channel?.close();
    };
  }, [enabled, listen, reload]);
  return {
    ...(enabled && state.key === key ? state : { key, data: null, loading: enabled, error: null }),
    reload,
  };
}
