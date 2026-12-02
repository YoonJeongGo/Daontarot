/** Public detail anchors only; wait for the async profile before restoring focus. */
export function focusVacationSection(id: "vacation" | "interest-alerts"): boolean {
  if (typeof document === "undefined") return false;
  const target = document.getElementById(id);
  if (!target) return false;
  const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  target.style.scrollMarginTop = `max(6rem, ${Math.max(0, headerBottom) + 16}px)`;
  target.scrollIntoView?.({ block: "start" });
  target.focus({ preventScroll: true });
  return true;
}
