import { useEffect, useRef } from "react";

/** Private catalog sessions are keyed by actor; ignore any mutation settled after unmount. */
export function useCatalogAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}
