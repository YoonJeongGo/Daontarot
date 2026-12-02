import { useEffect } from "react";

export function useDebouncedPageReset({
  page,
  reset,
  deps,
  delay = 300,
}: {
  page: number;
  reset: () => void;
  deps: React.DependencyList;
  delay?: number;
}) {
  useEffect(() => {
    if (page === 1) return;
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      reset();
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
