import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { deepEqual, useRouter, type ShouldBlockFn } from "@tanstack/react-router";

type Destination = Parameters<ShouldBlockFn>[0]["next"];
type Decision = { attempt: object; destination: Destination; resolve: (blocked: boolean) => void };

/** Only the router operation that opened the dialog receives its answer. The
 * editor keeps the body and request intact until a successful exit unmounts it. */
export function useIntentCommentLeave(
  attempt: object | null,
  checkingAccess: boolean,
  sending: () => boolean,
) {
  const router = useRouter();
  const latest = useRef({ attempt, checkingAccess, sending });
  latest.current = { attempt, checkingAccess, sending };
  const waiting = useRef<Decision | null>(null);
  const approved = useRef<Destination | null>(null);
  const mounted = useRef(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      waiting.current?.resolve(true);
      waiting.current = null;
      const destination = approved.current;
      if (!destination) return;
      requestAnimationFrame(() => {
        const location = router.history.location;
        if (
          router.parseLocation(location).pathname !== destination.pathname ||
          !deepEqual(router.options.parseSearch(location.search), destination.search)
        )
          return;
        const heading =
          document.querySelector<HTMLElement>("main h1") ??
          document.querySelector<HTMLElement>("main");
        if (
          heading &&
          (document.activeElement === document.body || !document.activeElement?.isConnected)
        ) {
          if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      });
    };
  }, [router]);

  const blockNavigation = useCallback<ShouldBlockFn>(({ next }) => {
    const { attempt, checkingAccess, sending } = latest.current;
    if (!mounted.current || !attempt || checkingAccess || sending() || waiting.current) return true;
    approved.current = null;
    return new Promise<boolean>((resolve) => {
      waiting.current = { attempt, destination: next, resolve };
      setOpen(true);
    });
  }, []);

  const answer = useCallback((leave: boolean) => {
    const decision = waiting.current;
    if (!decision) return;
    waiting.current = null;
    const current = latest.current;
    const allowed =
      leave &&
      mounted.current &&
      !current.checkingAccess &&
      !current.sending() &&
      current.attempt === decision.attempt;
    approved.current = allowed ? decision.destination : null;
    setOpen(false);
    decision.resolve(!allowed);
  }, []);

  useLayoutEffect(() => {
    if (checkingAccess) answer(false);
  }, [checkingAccess, answer]);

  return { open, answer, blockNavigation };
}
