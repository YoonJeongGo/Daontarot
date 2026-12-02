import { forumDefaultSearch, forumSearch, type ForumPost, type ForumSearch } from "./forum";
import { defaultStringifySearch } from "@tanstack/router-core";

const postIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The same public list fields, plus a bounded own-post identifier; no draft text or redirects. */
export function forumEditorNavigation(raw: Record<string, unknown>) {
  return {
    ...forumSearch(raw),
    ...(typeof raw.postId === "string" && postIdPattern.test(raw.postId)
      ? { postId: raw.postId }
      : {}),
  };
}

function forumReturnQuery(search: Partial<ForumSearch>) {
  const safe = forumSearch(search);
  const query: Record<string, string | number> = {};
  for (const key of Object.keys(forumDefaultSearch) as (keyof ForumSearch)[]) {
    if (safe[key] !== forumDefaultSearch[key]) query[key] = safe[key];
  }
  return query;
}

export function forumReaderReturn(search: Partial<ForumSearch>, postId?: string): string {
  const base =
    typeof postId === "string" && postIdPattern.test(postId)
      ? `/community/post/${postId}`
      : "/community";
  return base + defaultStringifySearch(forumReturnQuery(search));
}

export function forumEditorReturn(search: Partial<ForumSearch> = {}, postId?: string): string {
  const query = forumReturnQuery(search);
  if (typeof postId === "string" && postIdPattern.test(postId)) query.postId = postId;
  return "/community/write" + defaultStringifySearch(query);
}

/** New drafts inherit public selections only. Stored posts remain the source for edits. */
export function forumEditorSeed(
  search: Partial<ForumSearch> = {},
): Pick<ForumPost, "board" | "topic" | "specialty"> {
  const safe = forumSearch(search);
  const board = safe.board === "all" ? "general" : safe.board;
  return {
    board,
    topic: safe.topic === "all" ? "general" : safe.topic,
    specialty: board === "review" ? safe.specialty : "all",
  };
}
