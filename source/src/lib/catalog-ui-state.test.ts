import { describe, expect, it } from "vitest";
import { catalogFilterChange, normalizeCatalogSearch } from "./catalog-ui-state";

describe("catalog URL state", () => {
  it("rejects malformed tags instead of truncating them into a different stored tag", () => {
    expect(() => normalizeCatalogSearch({ concern: "가".repeat(31) })).toThrow();
    expect(() => normalizeCatalogSearch({ concern: ["연애"] })).toThrow();
    expect(normalizeCatalogSearch({ concern: " 등록되지 않은 고민 " }).concern).toBe(
      "등록되지 않은 고민",
    );
  });
  it("keeps independent supported filters while bounding malformed URL values", () => {
    expect(
      normalizeCatalogSearch({
        query: "  연애  ",
        region: "서울",
        concern: "진로",
        field: "tarot",
        method: "telephone",
        today: "true",
        online: "false",
        sort: "distance",
        page: "100000",
        size: 999,
      }),
    ).toEqual({
      query: "연애",
      region: "서울",
      concern: "진로",
      field: "tarot",
      method: "all",
      today: true,
      online: false,
      coupons: false,
      sort: "name",
      page: 1000,
      size: 12,
    });
    expect(
      normalizeCatalogSearch({ page: "NaN", query: ["bad"], region: "가".repeat(50) }),
    ).toMatchObject({ page: 1, query: "", region: "가".repeat(40) });
  });
  it("resets pagination for a filter change without dropping the search combination", () => {
    expect(
      catalogFilterChange(
        {
          query: "진로",
          region: "부산",
          field: "tarot",
          method: "booking",
          today: true,
          page: 5,
          sort: "reviews",
        },
        { concern: "직장" },
      ),
    ).toMatchObject({
      query: "진로",
      region: "부산",
      field: "tarot",
      method: "booking",
      concern: "직장",
      today: true,
      page: 1,
      sort: "reviews",
    });
  });
});
