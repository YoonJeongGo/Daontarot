import type { ForumSearch } from "./forum";

// Only list navigation state is kept in this tab. Post/comment bodies are never stored.
export function forumScrollKey(ownerId: string | null, search: ForumSearch) {
  return `daon:forum:scroll:${ownerId ?? "guest"}:${JSON.stringify(search)}`;
}
export function rememberForumScroll(key: string, position: number) {
  if (!Number.isFinite(position) || position < 0) return;
  try {
    sessionStorage.setItem(key, String(Math.min(position, 10_000_000)));
  } catch {
    /* Storage is optional. */
  }
}
export function readForumScroll(key: string): number | null {
  try {
    const value = sessionStorage.getItem(key);
    const position = value === null ? NaN : Number(value);
    return Number.isFinite(position) && position >= 0 && position <= 10_000_000 ? position : null;
  } catch {
    return null;
  }
}
