import { describe, expect, it } from "vitest";
import {
  ownReviewQuery,
  parseReviewLibrarySearch,
  reviewLibraryQuery,
} from "./review-library.types";
import { parseBookingSearch } from "./booking-search-parser";
import { REVIEW_STYLES } from "./review-extensions.types";
describe("review library input boundaries", () => {
  it("does not accept a client-selected owner or private identifier", () => {
    expect(() => ownReviewQuery.parse({ userId: "other-owner" })).toThrow();
    expect(() => reviewLibraryQuery.parse({ bookingId: "private" })).toThrow();
  });
  it("validates bounded pagination and curated modes/concerns without accepting a rating exclusion", () => {
    expect(() => ownReviewQuery.parse({ page: 0 })).toThrow();
    expect(() => reviewLibraryQuery.parse({ mode: "highest" })).toThrow();
    expect(() => reviewLibraryQuery.parse({ concern: "민감한 자유 입력" })).toThrow();
    expect(reviewLibraryQuery.parse({ mode: "helpful", concern: "연애" })).toEqual({
      tarotistId: null,
      mode: "helpful",
      concern: "연애",
      style: "",
      page: 1,
    });
  });
  it.each(REVIEW_STYLES)("accepts the existing review style %s", (style) => {
    expect(reviewLibraryQuery.parse({ style }).style).toBe(style);
  });
  it.each(["invented", "따뜻한", " 차분한", ["차분한"], ["차분한", "차분한"], null, 1, true, {}])(
    "rejects invalid style input %j in a direct API payload",
    (style) => expect(() => reviewLibraryQuery.parse({ style })).toThrow(),
  );
  it("does not accept a screen-only return destination as an API filter", () => {
    expect(() => reviewLibraryQuery.parse({ questionReturn: "/question-requests" })).toThrow();
  });
  it.each([
    "style=invalid",
    "style=차분한&style=구체적인",
    "style=차분한&style=차분한",
    "style=%5B%22차분한%22%5D",
    "style=null",
    "style=12",
    "style=true",
  ])("normalizes only invalid style and retains other valid URL conditions: %s", (style) => {
    const tarotistId = "11111111-1111-4111-8111-111111111111";
    const raw = parseBookingSearch(
      `?tarotistId=${tarotistId}&mode=followup&concern=연애&page=4&${style}`,
    );
    expect(parseReviewLibrarySearch(raw)).toEqual({
      tarotistId,
      mode: "followup",
      concern: "연애",
      page: 4,
      style: "",
    });
  });
  it("keeps legacy URLs and normalizes each malformed field independently", () => {
    expect(
      parseReviewLibrarySearch(parseBookingSearch("?mode=helpful&concern=직장&page=2")),
    ).toEqual({
      tarotistId: null,
      mode: "helpful",
      concern: "직장",
      page: 2,
      style: "",
    });
    expect(
      parseReviewLibrarySearch({ mode: "helpful", concern: "bad", page: -1, style: "차분한" }),
    ).toEqual({
      tarotistId: null,
      mode: "helpful",
      concern: "",
      page: 1,
      style: "차분한",
    });
  });
});
