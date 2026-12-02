import { readQwrSearch, qwrHref } from "./question-recruitment";

/** Only question screens may supply the optional review-list return link. */
export function questionReviewReturn(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    return undefined;
  const url = new URL(value, "https://question-return.invalid");
  if (url.origin !== "https://question-return.invalid" || url.hash) return undefined;
  if (
    /^\/questions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      url.pathname,
    )
  )
    return url.pathname;
  if (url.pathname !== "/question-requests") return undefined;
  return qwrHref(readQwrSearch(Object.fromEntries(url.searchParams)));
}

export function questionReviewsHref(
  counselorId: string,
  mode: "all" | "followup",
  returnTo?: string,
) {
  const query = new URLSearchParams({ tarotistId: counselorId, mode, page: "1" });
  const destination = questionReviewReturn(returnTo);
  if (destination) query.set("questionReturn", destination);
  return "/reviews?" + query;
}
