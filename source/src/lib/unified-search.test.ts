import { describe, expect, it } from "vitest";
import { resolveLoginRedirect } from "./login-redirect";
import {
  parseSearchNavigation,
  safeSearchHref,
  searchConcernDestination,
  searchCounselorQuery,
  searchCounselorReturn,
  unifiedSearchHref,
  unifiedSearchSchema,
} from "./unified-search";
describe("search navigation boundary", () => {
  it("keeps personal search through login, details, paging and supported filters without putting it in a public query", () => {
    const filters = parseSearchNavigation({
      query: "상담",
      group: "counselors",
      page: 2,
      consulted: "true",
      noteSupport: "true",
      region: "서울",
      sort: "rating",
    });
    expect(filters.consulted).toBe(true);
    expect(searchCounselorQuery(filters).noteSupport).toBe(true);
    expect(parseSearchNavigation({ noteSupport: "false" })).not.toHaveProperty("noteSupport");
    expect(searchCounselorQuery(filters)).not.toHaveProperty("consulted");
    const id = "12345678-1234-4000-8000-123456789abc";
    const href = safeSearchHref(
      { id, href: `/counselors/${id}`, title: "t", summary: "s", private: false },
      "counselors",
      filters,
    )!;
    const detailSearch = Object.fromEntries(new URL(href, "https://local.invalid").searchParams);
    expect(detailSearch.consulted).toBe("true");
    expect(detailSearch.noteSupport).toBe("true");
    const back = searchCounselorReturn(detailSearch)!;
    expect(
      parseSearchNavigation(
        Object.fromEntries(new URL(back, "https://local.invalid").searchParams),
      ),
    ).toMatchObject(filters);
    expect(resolveLoginRedirect(unifiedSearchHref(filters))).toBe(unifiedSearchHref(filters));
    expect(resolveLoginRedirect("/search?consulted=true&consulted=false")).toBeNull();
    expect(resolveLoginRedirect("/search?query=x&returnTo=https://outside.invalid")).not.toContain(
      "outside",
    );
    for (const consulted of [false, "false", ["true"], 1])
      expect(parseSearchNavigation({ consulted })).not.toHaveProperty("consulted");
  });
  it("preserves supported counselor destination filters without inventing aliases or truncating invalid tags", () => {
    const search = parseSearchNavigation({
      query: "  상담  ",
      group: "news",
      page: 9,
      concern: "연애",
      region: "서울",
      sort: "rating",
      coupons: "true",
      online: true,
      method: "booking",
    });
    expect(search).toMatchObject({
      query: "상담",
      group: "news",
      page: 9,
      concern: "연애",
      region: "서울",
      sort: "rating",
      coupons: true,
      online: true,
      method: "booking",
    });
    expect(searchConcernDestination(search, "연애 관계")).toMatchObject({
      query: "상담",
      concern: "연애 관계",
      region: "서울",
      sort: "rating",
      page: 1,
      coupons: true,
      online: true,
      method: "booking",
    });
    expect(() => searchConcernDestination(search, "연애".repeat(16))).toThrow();
    expect(() => parseSearchNavigation({ concern: ["연애"] })).toThrow();
    expect(() => parseSearchNavigation({ concern: "가".repeat(31) })).toThrow();
    expect(searchConcernDestination(search, "존재하지 않는 주제").concern).toBe(
      "존재하지 않는 주제",
    );
  });
  it("normalizes untrusted navigation without allowing arbitrary groups or invalid pages", () => {
    expect(parseSearchNavigation({ query: "  고민  ", group: "questions", page: "3" })).toEqual({
      query: "고민",
      group: "questions",
      page: 3,
    });
    expect(parseSearchNavigation({ query: "x", group: "all", page: 7 }).page).toBe(1);
    expect(parseSearchNavigation({ group: "__proto__", page: -1 })).toEqual({
      query: "",
      group: "all",
      page: 1,
    });
    expect(() => unifiedSearchSchema.parse({ query: "x", group: "all", page: 2 })).toThrow();
    expect(() =>
      unifiedSearchSchema.parse({ query: "x", group: "questions", page: 1, actorId: "fake" }),
    ).toThrow();
  });
  it("renders only exact internal result destinations", () => {
    const id = "12345678-1234-4000-8000-123456789abc";
    const item = { id, href: `/questions/${id}`, title: "t", summary: "s", private: true };
    expect(safeSearchHref(item, "questions")).toBe(item.href);
    for (const href of [
      "https://example.invalid",
      "//example.invalid",
      `/questions/${id}?redirect=external`,
      `/news/${id}`,
    ])
      expect(safeSearchHref({ ...item, href }, "questions")).toBeNull();
  });
  it("keeps the complete unified search context through a counselor detail URL and validates its return", () => {
    const filters = parseSearchNavigation({
      query: "상담",
      group: "counselors",
      page: 2,
      region: "서울",
      concern: "진로",
      online: "true",
      coupons: "true",
      sort: "reviews",
    });
    const id = "12345678-1234-4000-8000-123456789abc";
    const item = {
      id,
      href: `/counselors/${id}`,
      title: "선생님",
      summary: "소개",
      private: false,
    };
    const url = new URL(safeSearchHref(item, "counselors", filters)!, "https://local.invalid");
    expect(url.pathname).toBe(item.href);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      query: "상담",
      page: "2",
      region: "서울",
      concern: "진로",
      sort: "reviews",
      coupons: "true",
    });
    expect(url.searchParams.get("searchGroup")).toBe("counselors");
    const back = searchCounselorReturn(Object.fromEntries(url.searchParams));
    expect(new URL(back!, "https://local.invalid").pathname).toBe("/search");
    expect(
      parseSearchNavigation(
        Object.fromEntries(new URL(back!, "https://local.invalid").searchParams),
      ),
    ).toMatchObject(filters);
    expect(searchCounselorQuery(filters)).toMatchObject({
      query: "상담",
      size: 12,
      page: 2,
      coupons: true,
    });
    expect(searchCounselorQuery({ ...filters, group: "all", page: 1 }).page).toBe(1);
  });
  it.each([
    "https://evil.invalid/search",
    "//evil.invalid",
    "/search",
    "questions",
    "__proto__",
    "",
    undefined,
    null,
    ["counselors"],
  ])("rejects a destination URL or unrelated group marker %s", (searchGroup) => {
    expect(searchCounselorReturn({ query: "x", searchGroup })).toBeUndefined();
  });
  it("keeps the longest supported Korean search and filters within the existing login return boundary", () => {
    const filters = parseSearchNavigation({
      query: "가".repeat(80),
      concern: "나".repeat(30),
      region: "다".repeat(40),
      group: "counselors",
      page: 1000,
      sort: "price_asc",
      online: true,
      today: true,
      coupons: true,
    });
    const id = "12345678-1234-4000-8000-123456789abc";
    const href = safeSearchHref(
      { id, title: "t", summary: "s", private: false, href: `/counselors/${id}` },
      "counselors",
      filters,
    )!;
    expect(resolveLoginRedirect(href)).toBe(href);
    expect(href.length).toBeLessThanOrEqual(2048);
    const back = searchCounselorReturn(
      Object.fromEntries(new URL(href, "https://local.invalid").searchParams),
    );
    expect(
      parseSearchNavigation(
        Object.fromEntries(new URL(back!, "https://local.invalid").searchParams),
      ),
    ).toMatchObject(filters);
    expect(searchCounselorReturn({ searchGroup: "all", query: "" })).toBeUndefined();
    expect(
      searchCounselorReturn({ searchGroup: "all", query: "x", concern: "가".repeat(31) }),
    ).toBeUndefined();
    expect(unifiedSearchHref({ query: "x", group: "all", page: 1 })).toBe(
      "/search?query=x&group=all&page=1",
    );
  });
});
