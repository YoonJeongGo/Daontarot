import { resolveHomeRankingHash } from "./community-types";

/** Restore only known home rank anchors, including the old card's list fallback. */
export function restoreHomeRankingFocus(hash: string): boolean {
  if (typeof document === "undefined") return false;
  const destination = resolveHomeRankingHash(hash);
  if (!destination) return false;
  const target =
    document.getElementById(destination.target) ?? document.getElementById(destination.fallback);
  if (!target) return false;
  // Large text can wrap the sticky header beyond the usual six-rem margin.
  // Native/router hash scrolling also observes this same adjusted margin.
  const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  target.style.scrollMarginTop = `max(6rem, ${Math.max(0, headerBottom) + 16}px)`;
  target.scrollIntoView?.({ block: "start" });
  target.focus({ preventScroll: true });
  return true;
}
