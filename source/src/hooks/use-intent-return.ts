import { useRouterState } from "@tanstack/react-router";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import type { IntentKind } from "@/lib/intents";

export function useIntentReturn(kind: IntentKind) {
  const listPath = kind === "prediction" ? "/predictions" : "/wishes";
  const currentPath = useRouterState({
    select: (state) =>
      state.location.pathname === listPath
        ? `${state.location.pathname}${state.location.searchStr}`
        : listPath,
  });
  return resolveLoginRedirect(currentPath) ?? listPath;
}
