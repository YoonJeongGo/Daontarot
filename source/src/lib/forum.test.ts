import { describe, expect, it } from "vitest";
import {
  forumCommentSchema,
  forumDefaultSearch,
  forumListSchema,
  forumSaveSchema,
  forumSearch,
} from "./forum";
import { forumScrollKey, readForumScroll, rememberForumScroll } from "./forum-navigation";
import { forumNotices, forumRpcNotice, safeForumReadError } from "./forum-feedback";
const uuid = "10000000-0000-4000-8000-000000000001";
describe("forum boundaries", () => {
  it("preserves exact missing/authority notices while suppressing unexpected server details", () => {
    expect(safeForumReadError(new Error(forumRpcNotice("FORUM_NOT_FOUND")))).toBe(
      forumNotices.missing,
    );
    expect(safeForumReadError(new Error(forumRpcNotice("SUPPORT_FORBIDDEN")))).toBe(
      forumNotices.forbidden,
    );
    expect(safeForumReadError(new Error(forumNotices.missing + " secret=value"))).toBe(
      forumNotices.unavailable,
    );
    expect(safeForumReadError(new Error("내부 SQL private.forum_posts"))).toBe(
      forumNotices.unavailable,
    );
  });
  it("keeps list scroll positions separate by account and URL filters", () => {
    sessionStorage.clear();
    const key = forumScrollKey("owner-a", { ...forumDefaultSearch, query: "상담", page: 2 });
    rememberForumScroll(key, 720);
    expect(readForumScroll(key)).toBe(720);
    expect(
      readForumScroll(forumScrollKey("owner-b", { ...forumDefaultSearch, query: "상담", page: 2 })),
    ).toBeNull();
    expect(
      readForumScroll(forumScrollKey("owner-a", { ...forumDefaultSearch, query: "상담", page: 1 })),
    ).toBeNull();
    rememberForumScroll(key, NaN);
    expect(readForumScroll(key)).toBe(720);
  });
  it("rejects caller-invented author/role flags and blank or oversized text", () => {
    const input = {
      postId: null,
      board: "general",
      topic: "love",
      specialty: "all",
      title: "제목",
      body: "내용",
      revision: 0,
      requestId: uuid,
    };
    expect(forumSaveSchema.parse(input)).toEqual(input);
    for (const extras of [
      { authorId: uuid },
      { isAdmin: true },
      { counselorId: uuid },
      { anonymous: false },
    ])
      expect(forumSaveSchema.safeParse({ ...input, ...extras }).success).toBe(false);
    for (const title of ["\n\t", "x".repeat(161)])
      expect(forumSaveSchema.safeParse({ ...input, title }).success).toBe(false);
    expect(forumSaveSchema.safeParse({ ...input, body: "x".repeat(10001) }).success).toBe(false);
  });
  it("restores valid URL search fields and normalizes only invalid fields", () => {
    expect(
      forumSearch({
        board: "anonymous",
        topic: "love",
        sort: "week",
        page: "3",
        query: " 상담 ",
        scope: "mine",
      }),
    ).toEqual({
      ...forumDefaultSearch,
      board: "anonymous",
      topic: "love",
      sort: "week",
      page: 3,
      query: "상담",
      scope: "mine",
    });
    expect(forumSearch({ board: "<script>", page: "Infinity", scope: "admin" })).toEqual(
      forumDefaultSearch,
    );
    expect(forumListSchema.safeParse({ ...forumDefaultSearch, page: 10001 }).success).toBe(false);
  });
  it("allows deletion with empty text and rejects an empty new comment", () => {
    const input = {
      postId: uuid,
      commentId: uuid,
      parentId: null,
      body: "",
      revision: 1,
      delete: true,
      requestId: uuid,
    };
    expect(forumCommentSchema.safeParse(input).success).toBe(true);
    expect(forumCommentSchema.safeParse({ ...input, delete: false }).success).toBe(false);
  });
});
