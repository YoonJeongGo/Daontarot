import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export type PasswordSessionStatus =
  | "checking"
  | "ready"
  | "expired"
  | "used"
  | "invalid"
  | "unavailable";
type Snapshot = { status: PasswordSessionStatus; ownerId: string | null; recovery: boolean };

/** Only the existing caller's verified Auth session enables password changes.
 * Recovery notifications are not treated as identity verification by themselves. */
export function usePasswordSession(linkError?: "expired" | "used" | "invalid", redirected = false) {
  const [state, setState] = useState<Snapshot>({
    status: linkError ?? "checking",
    ownerId: null,
    recovery: false,
  });
  const [attempt, setAttempt] = useState(0);
  const identity = useRef<string | null>(null),
    generation = useRef(0);
  const invalidate = (status: PasswordSessionStatus) => {
    generation.current++;
    identity.current = null;
    setState({ status, ownerId: null, recovery: false });
  };
  useEffect(() => {
    if (redirected) return;
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined,
      deadline: ReturnType<typeof setTimeout> | undefined;
    identity.current = null;
    const initial = ++generation.current;
    const current = (version: number) => live && version === generation.current;
    const finish = (snapshot: Snapshot, version: number) => {
      if (!current(version)) return;
      clearTimeout(deadline);
      identity.current = snapshot.status === "ready" ? snapshot.ownerId : null;
      setState(snapshot);
    };
    const startDeadline = (version: number) => {
      clearTimeout(deadline);
      deadline = setTimeout(() => {
        if (current(version)) {
          generation.current++;
          identity.current = null;
          setState({ status: "unavailable", ownerId: null, recovery: false });
        }
      }, 15000);
    };
    const verify = async (ownerId: string | null, recovery: boolean, version: number) => {
      if (!current(version)) return;
      if (!ownerId) {
        finish({ status: "invalid", ownerId: null, recovery: false }, version);
        return;
      }
      try {
        const checked = await supabase.auth.getUser();
        if (checked.error) {
          finish(
            {
              status:
                checked.error.status === 401 || checked.error.status === 403
                  ? "expired"
                  : "unavailable",
              ownerId: null,
              recovery: false,
            },
            version,
          );
          return;
        }
        if (checked.data.user?.id !== ownerId) {
          finish({ status: "invalid", ownerId: null, recovery: false }, version);
          return;
        }
        finish({ status: "ready", ownerId, recovery }, version);
      } catch {
        finish({ status: "unavailable", ownerId: null, recovery: false }, version);
      }
    };
    if (linkError) {
      setState({ status: linkError, ownerId: null, recovery: false });
      return () => {
        live = false;
      };
    }
    setState({ status: "checking", ownerId: null, recovery: false });
    startDeadline(initial);
    let unsubscribe: (() => void) | undefined;
    try {
      const listener = supabase.auth.onAuthStateChange((event, session) => {
        if (!live) return;
        if (event === "USER_UPDATED") return;
        const version = ++generation.current;
        identity.current = null;
        clearTimeout(timer);
        clearTimeout(deadline);
        if (event === "SIGNED_OUT" || !session) {
          setState({ status: "invalid", ownerId: null, recovery: false });
          return;
        }
        const recovery = event === "PASSWORD_RECOVERY";
        setState({ status: "checking", ownerId: session.user.id, recovery });
        startDeadline(version);
        // Do not call Auth again while its synchronous event notification is locked.
        timer = setTimeout(() => {
          void verify(session.user.id, recovery, version);
        }, 0);
      });
      unsubscribe = () => listener.data.subscription.unsubscribe();
      void Promise.resolve()
        .then(() => supabase.auth.getSession())
        .then((result) => {
          if (!current(initial)) return;
          if (result.error) {
            finish({ status: "unavailable", ownerId: null, recovery: false }, initial);
            return;
          }
          void verify(result.data.session?.user.id ?? null, false, initial);
        })
        .catch(() => finish({ status: "unavailable", ownerId: null, recovery: false }, initial));
    } catch {
      finish({ status: "unavailable", ownerId: null, recovery: false }, initial);
    }
    return () => {
      live = false;
      identity.current = null;
      clearTimeout(timer);
      clearTimeout(deadline);
      unsubscribe?.();
    };
  }, [attempt, linkError, redirected]);
  return {
    ...state,
    retry: () => setAttempt((value) => value + 1),
    invalidate,
    isCurrent: (ownerId: string) => identity.current === ownerId,
  };
}
