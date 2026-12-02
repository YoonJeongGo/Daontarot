import { describe, expect, it } from "vitest";
import {
  questionDetailHref,
  questionListHref,
  readQuestionListSearch,
} from "./question-list-navigation";

describe("question search and explicit detail return", () => {
  it("carries the same existing list filters through a detail URL and back", () => {
    const filters = {
      query: "진로 & 합격",
      kind: "choice",
      access: "public",
      scope: "mine",
      sort: "participation",
      page: 3,
    };
    const detail = new URL(questionDetailHref("question-a", filters), "https://local.invalid");
    expect(detail.pathname).toBe("/questions/question-a");
    const restored = readQuestionListSearch(Object.fromEntries(detail.searchParams));
    expect(restored).toEqual(filters);
    expect(questionListHref(restored)).toBe("/questions" + detail.search);
  });

  it("uses the original list defaults for a direct detail visit", () => {
    expect(questionListHref()).toBe("/questions");
    expect(questionDetailHref("question-a")).toBe("/questions/question-a");
    expect(readQuestionListSearch({})).toEqual({
      query: "",
      kind: "all",
      access: "all",
      scope: "all",
      sort: "recent",
      page: 1,
    });
  });

  it("keeps existing query and page bounds and drops unsupported return parameters", () => {
    const safe = readQuestionListSearch({
      query: "가".repeat(90),
      kind: "unknown",
      access: "private",
      scope: "admin",
      sort: "wrong",
      page: 10001,
      redirectTo: "https://outside.invalid",
      access_token: "unused",
      hash: "unused",
    });
    expect(safe).toEqual({
      query: "가".repeat(80),
      kind: "all",
      access: "all",
      scope: "all",
      sort: "recent",
      page: 1,
    });
    const href = questionListHref({
      ...safe,
      redirectTo: "//outside.invalid",
      access_token: "unused",
    });
    expect(href).not.toContain("redirectTo");
    expect(href).not.toContain("access_token");
    expect(new URL(href, "https://local.invalid").origin).toBe("https://local.invalid");
  });

  it("does not turn a path-like question ID into a different destination", () => {
    const href = questionDetailHref("../login?redirectTo=//outside.invalid", { query: "#검색" });
    const url = new URL(href, "https://local.invalid");
    expect(url.pathname).toBe("/questions/..%2Flogin%3FredirectTo%3D%2F%2Foutside.invalid");
    expect(url.searchParams.get("query")).toBe("#검색");
    expect(url.hash).toBe("");
  });
});
