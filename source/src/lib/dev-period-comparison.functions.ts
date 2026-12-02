import { createServerFn } from "@tanstack/react-start";

/**
 * Public development previews use only the fixed synthetic fixture in the route.
 * An unauthenticated preview must never read privileged operating records,
 * including when a production backend happens to be configured on a dev machine.
 * Actual operations data remains available only through authorized ops routes.
 */
export const getDevPeriodComparisonData = createServerFn({ method: "GET" }).handler(async () => ({
  available: false as const,
  since: "",
  payload: "[[],[]]",
}));
