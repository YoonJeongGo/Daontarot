import { describe, expect, it } from "vitest";
import { forumDefaultSearch } from "./forum";
import {
  forumEditorNavigation,
  forumEditorReturn,
  forumEditorSeed,
} from "./forum-editor-navigation";
import { resolveLoginRedirect } from "./login-redirect";
import { defaultParseSearch } from "@tanstack/react-router";

const id = "10000000-0000-4000-8000-000000000001";

describe("forum writing origin navigation", () => {
  it.each(["123", "true", "false", "null", "[1,2]", '{"public":true}'])(
    "keeps textual query %s through actual login and router decoding",
    (query) => {
      const destination = forumEditorReturn({ board: "anonymous", query, page: 2 });
      const result = resolveLoginRedirect(destination)!;
      const search = defaultParseSearch(new URL(result, "https://local.invalid").search);
      expect(forumEditorNavigation(search)).toMatchObject({ board: "anonymous", query, page: 2 });
    },
  );
  it("preserves board, topic, search and page through login without carrying draft content", () => {
    const search = {
      ...forumDefaultSearch,
      board: "anonymous" as const,
      topic: "career" as const,
      query: "공개 검색",
      page: 2,
      sort: "month" as const,
      scope: "mine" as const,
    };
    const destination = forumEditorReturn(search, id);
    expect(
      resolveLoginRedirect(
        destination + "&title=private&body=private&userId=other&redirectTo=https://outside.invalid",
      ),
    ).toBe(destination);
    const parsed = forumEditorNavigation(
      Object.fromEntries(new URL(destination, "https://local.invalid").searchParams),
    );
    expect(parsed).toEqual({ ...search, postId: id });
    expect(forumEditorSeed(parsed)).toEqual({
      board: "anonymous",
      topic: "career",
      specialty: "all",
    });
  });

  it("keeps old direct writing and editing URLs and supplies a public default seed", () => {
    expect(forumEditorReturn()).toBe("/community/write");
    expect(forumEditorReturn({}, id)).toBe(`/community/write?postId=${id}`);
    expect(forumEditorSeed()).toEqual({ board: "general", topic: "general", specialty: "all" });
    expect(forumEditorSeed({ board: "review", topic: "money", specialty: "tarot" })).toEqual({
      board: "review",
      topic: "money",
      specialty: "tarot",
    });
  });

  it("does not create draft fields from arbitrary URLs or ambiguous private post IDs", () => {
    const parsed = forumEditorNavigation({
      board: ["anonymous", "general"],
      topic: "invalid",
      page: "10001",
      query: "공개",
      postId: [id, id],
      title: "private",
      body: "private",
      redirectTo: "/admin",
    });
    expect(parsed).toEqual({ ...forumDefaultSearch, query: "공개" });
    expect(
      resolveLoginRedirect(
        `/community/write?board=anonymous&board=notice&postId=${id}&postId=${id}&query=public`,
      ),
    ).toBe("/community/write?query=public");
    expect(resolveLoginRedirect("//outside.invalid/community/write?board=anonymous")).toBeNull();
  });
});
