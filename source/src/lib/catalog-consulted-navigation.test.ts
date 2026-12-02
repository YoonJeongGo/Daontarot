import { describe, expect, it } from "vitest";
import {
  catalogFilterChange,
  consultedCatalogReturn,
  normalizeCatalogSearch,
  publicCatalogQuery,
} from "./catalog-ui-state";
import { catalogQuerySchema } from "./catalog-input";
import { discoveryCatalogFilters, discoveryLoginReturn } from "./catalog-discovery-state";
import { parseSearchNavigation } from "./unified-search";
import { resolveLoginRedirect } from "./login-redirect";
describe("personal catalog URL stays out of public query contracts", () => {
  it("normalizes only explicit personal true and resets page without losing other filters", () => {
    const search = normalizeCatalogSearch({
      consulted: "true",
      query: "진로",
      region: "서울",
      sort: "reviews",
      coupons: true,
      page: 3,
    });
    expect(search.consulted).toBe(true);
    expect(catalogFilterChange(search, { concern: "가족" })).toMatchObject({
      consulted: true,
      query: "진로",
      region: "서울",
      sort: "reviews",
      coupons: true,
      concern: "가족",
      page: 1,
    });
    expect(catalogFilterChange(search, { consulted: false })).not.toHaveProperty("consulted");
    for (const consulted of [false, "false", ["true"], 1, "yes", undefined])
      expect(normalizeCatalogSearch({ consulted })).not.toHaveProperty("consulted");
  });
  it("sends the existing public query only and rejects caller injection into the API schema", () => {
    const search = normalizeCatalogSearch({ consulted: true, page: 2, online: true });
    expect(publicCatalogQuery(search)).toEqual(normalizeCatalogSearch({ page: 2, online: true }));
    expect(catalogQuerySchema.safeParse(search).success).toBe(false);
    expect(catalogQuerySchema.safeParse({ userId: "private" }).success).toBe(false);
  });
  it("keeps discovery public and preserves the explicitly selected condition in unified search", () => {
    const query = { consulted: true, region: "서울", coupons: true, query: "진로", page: 2 };
    expect(discoveryCatalogFilters(query)).not.toHaveProperty("consulted");
    expect(discoveryLoginReturn(query, { discoveryMode: "regular" })).not.toContain("consulted");
    expect(parseSearchNavigation({ ...query, group: "counselors" })).toMatchObject({
      region: "서울",
      coupons: true,
      page: 2,
      consulted: true,
    });
  });
  it("returns from login to the same personal query and page using only validated local state", () => {
    const target = consultedCatalogReturn({
      query: "진로",
      region: "서울",
      coupons: true,
      sort: "reviews",
      page: 2,
    });
    expect(resolveLoginRedirect(target)).toBe(target);
    const returned = new URL(target, "https://local.invalid");
    expect(returned.pathname).toBe("/counselors");
    expect(Object.fromEntries(returned.searchParams)).toMatchObject({
      consulted: "true",
      query: "진로",
      region: "서울",
      coupons: "true",
      sort: "reviews",
      page: "2",
    });
    expect(resolveLoginRedirect("/counselors?consulted=true&consulted=false")).toBe("/counselors");
    expect(resolveLoginRedirect("/counselors?consulted=https://outside.invalid")).toBe(
      "/counselors",
    );
  });
});
