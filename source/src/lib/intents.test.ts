import { describe, expect, it } from "vitest";
import {
  intentFilterChange,
  intentListRequest,
  intentListReturn,
  intentPostSearch,
  intentSavedPostSearch,
  intentSearch,
  intentSearchSchema,
} from "./intents";

const postId = "10000000-0000-4000-8000-000000000001";

describe("independent intent list and comment navigation pages", () => {
  it.each(["prediction", "wish"] as const)(
    "preserves the originating %s list while comments paginate",
    (kind) => {
      const list = intentSearch(
        { page: 2, query: "다음 계획", topic: "career", scope: "all", sort: "popular" },
        kind,
      );
      const opened = intentPostSearch(list, postId);
      expect(opened).toEqual({ ...list, postId, write: false, page: 1, listPage: 2 });
      const commentPage = { ...opened, page: 2 };
      expect(intentListReturn(commentPage)).toEqual({
        ...list,
        postId: undefined,
        write: false,
        listPage: undefined,
      });
      expect(intentListRequest(list)).not.toHaveProperty("listPage");
      expect(intentListRequest(commentPage)).toEqual(intentSearchSchema.parse(commentPage));
      expect(intentListRequest(commentPage)).not.toHaveProperty("listPage");
    },
  );

  it("keeps legacy direct-detail page as the comment page and defaults list return to one", () => {
    const direct = intentSearch({ postId, page: 7, query: "기존 주소" }, "wish");
    expect(direct.page).toBe(7);
    expect(direct.listPage).toBeUndefined();
    expect(intentListReturn(direct)).toMatchObject({
      page: 1,
      query: "기존 주소",
      postId: undefined,
    });
  });

  it.each([
    0,
    -1,
    10001,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    true,
    "2",
    "https://outside.invalid",
    null,
    {},
    [],
  ])("ignores invalid listPage %j without dropping valid list filters", (listPage) => {
    const current = intentSearch(
      {
        postId,
        page: 2,
        listPage,
        query: "유지할 검색",
        topic: "love",
        period: "past",
        sort: "popular",
      },
      "prediction",
    );
    expect(current).toMatchObject({
      postId,
      page: 2,
      query: "유지할 검색",
      topic: "love",
      period: "past",
      sort: "popular",
    });
    expect(current.listPage).toBeUndefined();
    expect(intentListReturn(current).page).toBe(1);
  });

  it.each([1, 10000])(
    "accepts bounded list page %i independently of the comment page",
    (listPage) => {
      const detail = intentSearch({ postId, page: 4, listPage }, "wish");
      expect(detail.page).toBe(4);
      expect(intentListReturn(detail).page).toBe(listPage);
    },
  );

  it("resets filtering and newly saved posts to list page one while preserving existing edit return", () => {
    const list = intentSearch({ page: 2, query: "원래 검색", topic: "career" }, "wish");
    expect(intentFilterChange(list, { topic: "love", listPage: 90 })).toMatchObject({
      page: 1,
      listPage: undefined,
      query: "원래 검색",
      topic: "love",
    });
    const writing = intentFilterChange(list, { write: true });
    const savedNew = intentSavedPostSearch(writing, postId);
    expect(savedNew).toMatchObject({ page: 1, postId, write: false, listPage: undefined });
    expect(intentListReturn(savedNew).page).toBe(1);
    const editing = { ...intentPostSearch(list, postId), write: true, page: 2 };
    const savedEdit = intentSavedPostSearch(editing, postId);
    expect(savedEdit).toMatchObject({ page: 1, listPage: 2, write: false });
    expect(intentListReturn(savedEdit).page).toBe(2);
  });
});
