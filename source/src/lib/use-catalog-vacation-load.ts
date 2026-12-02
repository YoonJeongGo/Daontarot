import { useEffect, useRef } from "react";
import type { CatalogVacation } from "./catalog-vacation";
import { useCommunityLoad } from "./use-community-load";

const maxTimeout = 2_147_483_647;

/** One boundary refresh for a complete query, never a timer or request per card. */
export function useCatalogVacationLoad<T extends object>(
  key: string,
  enabled: boolean,
  loader: () => Promise<T>,
  vacations: (data: T) => readonly (CatalogVacation | undefined)[],
  options: { preserveDataOnRefresh?: boolean; refreshInterval?: number } = {},
) {
  const observations = useRef(new WeakMap<object, number>());
  const lastStarted = useRef(0);
  const select = useRef(vacations);
  select.current = vacations;
  const result = useCommunityLoad(
    key,
    enabled,
    async () => {
      const started = performance.now();
      lastStarted.current = started;
      const data = await loader();
      if (data && typeof data === "object") observations.current.set(data, started);
      // Preserve identity: the consulted catalog also checks the actor-bound result reference.
      return data;
    },
    true,
    options.preserveDataOnRefresh ?? false,
  );
  const { data, loading, error, reload } = result;
  const refreshInterval = options.refreshInterval;
  useEffect(() => {
    if (!enabled || loading) return;
    const started = data ? observations.current.get(data) : undefined;
    const targets =
      !error && data && started !== undefined
        ? select.current(data).flatMap((vacation) => {
            if (!vacation?.nextBoundary) return [];
            const delay = Date.parse(vacation.nextBoundary) - Date.parse(vacation.asOf);
            return Number.isFinite(delay) && delay > 0 ? [started + delay] : [];
          })
        : [];
    if (refreshInterval && refreshInterval > 0) targets.push(lastStarted.current + refreshInterval);
    if (!targets.length) return;
    // Use the server's relative interval and a monotonic clock, not the device's date.
    // Counting response latency may refresh a little early; only the new server read
    // decides the state. A small floor prevents a tight loop near a boundary.
    let target = Math.min(...targets);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = target - performance.now();
      timer = setTimeout(
        () => {
          if (target - performance.now() > 0) schedule();
          else if (refreshInterval && document.visibilityState !== "visible") {
            // Preserve the home ranking's existing visible-page refresh policy.
            target = performance.now() + refreshInterval;
            schedule();
          } else reload();
        },
        Math.max(250, Math.min(maxTimeout, remaining)),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [key, enabled, data, loading, error, reload, refreshInterval]);
  return result;
}
