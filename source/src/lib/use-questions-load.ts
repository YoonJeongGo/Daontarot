import { useCallback, useEffect, useRef, useState } from "react";
import { safeReadError } from "./request-feedback";
import { questionError } from "./questions";

// Only defined notices may replace the safe transport fallback.
const safeQuestionReadMessages = new Set([
  questionError("QNA_NOT_FOUND"),
  questionError("QNA_INVALID"),
]);

/** Refresh question data without temporarily unmounting editors.
 * Account/resource key changes still mask old data synchronously; rejected reads
 * remove it. Editor drafts live outside the fetched-data branch. */
export function useQuestionsLoad<T>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  listen = true,
) {
  const currentLoader = useRef(loader);
  currentLoader.current = loader;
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
            error:
              error instanceof Error && safeQuestionReadMessages.has(error.message)
                ? error.message
                : safeReadError(error, "질문을 불러오지 못했어요. 잠시 후 다시 시도해 주세요."),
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
