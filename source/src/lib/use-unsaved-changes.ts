import { useCallback, useRef } from "react";
import { useBlocker, type ShouldBlockFn } from "@tanstack/react-router";

export const UNSAVED_CHANGES_MESSAGE = "저장하지 않은 내용이 있어요. 버리고 이동할까요?";

export type UnsavedChangesOptions = {
  /** A page with independent editors can supply their combined meaningful dirty state. */
  dirty?: boolean;
  pending?: boolean;
  /** Revoked/logout scopes must never hold navigation hostage to an old draft. */
  enabled?: boolean;
  /** Keep each editor's saved baseline until the actual transition unmounts it. */
  clearOnDiscard?: boolean;
  /** Restore the active editor after an actual router transition was blocked. */
  onBlocked?: () => void;
  /** An editor may resolve this particular router navigation while its draft is locked. */
  blockPendingNavigation?: ShouldBlockFn;
};

/** Keep the draft in its keyed component, never in browser storage. The snapshot is
 * compared with its last loaded/saved value; clear() also works before React commits
 * the success render, so a successful save can navigate without a false warning. */
export function useUnsavedChanges(snapshot: string, options: UnsavedChangesOptions = {}) {
  const current = useRef(snapshot);
  const saved = useRef(snapshot);
  const policy = useRef(options);
  current.current = snapshot;
  policy.current = options;
  const clear = useCallback((nextSnapshot?: string) => {
    const value = nextSnapshot ?? current.current;
    current.current = value;
    saved.current = value;
  }, []);
  const confirmDiscard = useCallback(() => {
    if (policy.current.enabled === false) return true;
    if (policy.current.pending) return false;
    if (!(policy.current.dirty ?? current.current !== saved.current)) return true;
    if (!window.confirm(UNSAVED_CHANGES_MESSAGE)) return false;
    if (policy.current.clearOnDiscard !== false) saved.current = current.current;
    return true;
  }, []);
  const shouldBlockFn = useCallback<ShouldBlockFn>(
    (navigation) => {
      if (
        policy.current.enabled !== false &&
        policy.current.pending &&
        policy.current.blockPendingNavigation
      )
        return policy.current.blockPendingNavigation(navigation);
      const blocked = !confirmDiscard();
      if (blocked) policy.current.onBlocked?.();
      return blocked;
    },
    [confirmDiscard],
  );
  const enableBeforeUnload = useCallback(
    () =>
      policy.current.enabled !== false &&
      Boolean(
        policy.current.pending || (policy.current.dirty ?? current.current !== saved.current),
      ),
    [],
  );
  useBlocker({ shouldBlockFn, enableBeforeUnload, disabled: options.enabled === false });
  return { clear, confirmDiscard };
}
