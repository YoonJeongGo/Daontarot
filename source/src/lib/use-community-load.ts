import { useCallback, useEffect, useRef, useState } from "react";
import { safeReadError } from "./request-feedback";

const defaultReadError = (error: unknown) =>
  safeReadError(error, "정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.");

export function announceCommunityChange() {
  window.dispatchEvent(new Event("daon:community-changed"));
  if (typeof window.BroadcastChannel === "function") {
    const channel = new BroadcastChannel("daon-community");
    channel.postMessage("changed");
    channel.close();
  }
}

/** Account/key changes mask old state immediately and discard late responses. */
export function useCommunityLoad<T>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  listen = true,
  preserveDataOnRefresh = false,
  errorMessage: (error: unknown) => string = defaultReadError,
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
      data: preserveDataOnRefresh && old.key === key ? old.data : null,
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
  }, [key, enabled, revision, preserveDataOnRefresh]);
  useEffect(() => {
    if (!enabled || !listen) return;
    window.addEventListener("daon:community-changed", reload);
    window.addEventListener("focus", reload);
    const channel =
      typeof window.BroadcastChannel === "function" ? new BroadcastChannel("daon-community") : null;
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
  // Keep the identity check internal. React treats "key" specially when consumers spread props.
  const current = enabled && state.key === key;
  return {
    data: current ? state.data : null,
    loading: current ? state.loading : enabled,
    error: current ? state.error : null,
    reload,
  };
}
