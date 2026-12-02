import { describe, expect, it } from "vitest";
import { discoverySchema } from "./catalog-discovery";
import {
  discoveryCatalogFilters,
  discoveryFilterChange,
  discoveryLoginReturn,
  discoveryNavigation,
  discoveryOptionsFromSearch,
  normalizeDiscoverySearch,
} from "./catalog-discovery-state";

describe("public discovery navigation and catalog conditions", () => {
  it("keeps a validated same-site login return with public filters and no device state", () => {
    const destination = discoveryLoginReturn(
      {
        query: "선생님",
        region: "서울",
        concern: "진로",
        sort: "price_asc",
        page: 3,
        coupons: true,
      },
      {
        discoveryMode: "nearby",
        discoveryArea: "busan",
        discoveryConcerns: "진로,가족",
        discoveryPage: 2,
        origin: { latitude: 37.6, longitude: 127 },
        consent: true,
        redirectTo: "https://outside.invalid",
      } as Parameters<typeof discoveryLoginReturn>[1],
    );
    const url = new URL(destination, "https://local.invalid");
    expect(url.origin).toBe("https://local.invalid");
    expect(url.pathname).toBe("/counselors");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      query: "선생님",
      region: "서울",
      concern: "진로",
      sort: "price_asc",
      page: "3",
      coupons: "true",
      discoveryMode: "nearby",
      discoveryArea: "busan",
      discoveryConcerns: "진로,가족",
      discoveryPage: "2",
    });
    expect(url.search).not.toMatch(/latitude|longitude|origin|consent|redirectTo|outside|37\.6/);
  });
  it("retains only bounded public selections and excludes device coordinates", () => {
    const search = normalizeDiscoverySearch({
      discoveryMode: "nearby",
      discoveryArea: "busan",
      discoveryPage: "2",
      discoveryConcerns: "진로,가족",
      latitude: 37.6,
      longitude: 127,
      origin: { latitude: 37.6, longitude: 127 },
      consent: true,
    });
    expect(search).toEqual({
      discoveryMode: "nearby",
      discoveryArea: "busan",
      discoveryPage: 2,
      discoveryConcerns: "진로,가족",
    });
    expect(
      discoveryOptionsFromSearch(search, {
        query: "선생님",
        region: "서울",
        concern: "진로",
        sort: "price_asc",
        page: 7,
        size: 24,
      }),
    ).toMatchObject({
      mode: "nearby",
      concerns: ["진로", "가족"],
      origin: { latitude: 35.2, longitude: 129.1 },
      page: 2,
      catalog: { query: "선생님", region: "서울", concern: "진로", sort: "price_asc" },
    });
    const options = discoveryOptionsFromSearch(search, {});
    expect(options?.catalog).not.toHaveProperty("page");
    expect(options?.catalog).not.toHaveProperty("size");
  });
  it("requires a new location choice on re-entry while device origin only works in memory", () => {
    const search = discoveryNavigation("nearby", [], "", 3);
    expect(search.discoveryArea).toBeUndefined();
    expect(discoveryOptionsFromSearch(search, {})).toBeNull();
    expect(
      discoveryOptionsFromSearch(search, {}, { latitude: 37.6, longitude: 127 }),
    ).toMatchObject({
      mode: "nearby",
      page: 3,
      origin: { latitude: 37.6, longitude: 127 },
    });
    expect(
      discoveryOptionsFromSearch(normalizeDiscoverySearch(JSON.parse(JSON.stringify(search))), {}),
    ).toBeNull();
  });
  it("resets discovery pagination for changed filters but preserves it for base-list paging", () => {
    const discovery = discoveryNavigation("nearby", [], "seoul", 3);
    expect(
      discoveryFilterChange(discovery, { query: "기존", page: 1 }, { query: "기존", page: 2 }),
    ).toEqual(discovery);
    for (const patch of [
      { query: "새 검색" },
      { region: "부산" },
      { concern: "가족" },
      { sort: "reviews" as const },
      { coupons: true },
    ]) {
      expect(discoveryFilterChange(discovery, {}, patch)).toEqual({
        ...discovery,
        discoveryPage: 1,
      });
    }
    expect(discoveryFilterChange({}, {}, { query: "검색" })).toEqual({});
  });
  it("shares catalog validation without accepting nested paging or invalid discovery topics", () => {
    const request = { mode: "regular", concerns: [], origin: null, page: 1 };
    expect(discoverySchema.parse(request)).toEqual(request);
    expect(
      discoverySchema.parse({ ...request, catalog: { query: "  검색  ", coupons: true } }).catalog,
    ).toEqual(discoveryCatalogFilters({ query: "검색", coupons: true }));
    for (const catalog of [
      { page: 2 },
      { size: 1 },
      { sort: "distance" },
      { field: "visit" },
      { query: "a".repeat(81) },
      { concern: "a".repeat(31) },
    ])
      expect(discoverySchema.safeParse({ ...request, catalog }).success).toBe(false);
    for (const value of ["없는주제", "진로,진로", ["진로"]])
      expect(() =>
        normalizeDiscoverySearch({ discoveryMode: "concerns", discoveryConcerns: value }),
      ).toThrow();
    expect(
      normalizeDiscoverySearch({ discoveryMode: "nearby", discoveryArea: "private-address" })
        .discoveryArea,
    ).toBeUndefined();
  });
});
