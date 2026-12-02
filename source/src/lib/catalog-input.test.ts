import { describe, expect, it } from "vitest";
import {
  catalogQuerySchema,
  catalogRpcQuery,
  counselorProfileSchema,
  deleteSearchSchema,
  favoriteSchema,
  isSafeCatalogUrl,
  recordSearchSchema,
} from "./catalog-input";

describe("catalog input boundary", () => {
  it("omits only the default false coupon RPC field while preserving true and every other supported condition", () => {
    const input = catalogQuerySchema.parse({
      query: "진로",
      page: 2,
      region: "서울",
      online: true,
      coupons: false,
    });
    expect(catalogRpcQuery(input)).toEqual(
      Object.fromEntries(Object.entries(input).filter(([key]) => key !== "coupons")),
    );
    expect(catalogRpcQuery({ ...input, coupons: true })).toEqual({ ...input, coupons: true });
    expect(input.coupons).toBe(false);
  });
  it("normalizes bounded public filters while rejecting unsupported advertised services and paging", () => {
    expect(catalogQuerySchema.parse({ query: "  진로  " })).toMatchObject({
      query: "진로",
      field: "all",
      method: "all",
      sort: "name",
      page: 1,
      size: 12,
    });
    for (const data of [
      { method: "phone" },
      { field: "saju" },
      { page: 0 },
      { size: 25 },
      { online: "true" },
      { userId: "other" },
      { query: "a".repeat(81) },
    ]) {
      expect(catalogQuerySchema.safeParse(data).success).toBe(false);
    }
  });
  it("requires explicit favorite state and deletion scope without caller identity input", () => {
    expect(
      favoriteSchema.safeParse({
        counselorId: "20000000-0000-4000-8000-000000000001",
        favorite: true,
      }).success,
    ).toBe(true);
    expect(
      favoriteSchema.safeParse({ counselorId: "20000000-0000-4000-8000-000000000001" }).success,
    ).toBe(false);
    expect(deleteSearchSchema.parse({ searchId: null })).toEqual({ searchId: null });
    expect(deleteSearchSchema.safeParse({}).success).toBe(false);
    expect(recordSearchSchema.safeParse({ query: "   " }).success).toBe(false);
  });
  it("requires safe HTTPS links, nonduplicate tags and a revision for public profile edits", () => {
    for (const url of ["https://example.invalid/a?x=1#y", ""])
      expect(isSafeCatalogUrl(url)).toBe(true);
    for (const url of [
      "http://example.invalid",
      "javascript:alert(1)",
      "https://user:pass@example.invalid",
      "https://example.invalid bad",
      "//example.invalid",
    ])
      expect(isSafeCatalogUrl(url)).toBe(false);
    const input = {
      counselorId: "20000000-0000-4000-8000-000000000001",
      revision: 0,
      region: "서울",
      fields: ["tarot"],
      methods: ["booking"],
      concernTags: ["진로"],
      styleTags: [],
      introduction: "소개",
      photoUrl: "",
      cases: [],
      blogLinks: [],
    };
    expect(counselorProfileSchema.safeParse(input).success).toBe(true);
    expect(
      counselorProfileSchema.safeParse({ ...input, concernTags: ["진로", "진로"] }).success,
    ).toBe(false);
    expect(counselorProfileSchema.safeParse({ ...input, methods: ["chat"] }).success).toBe(false);
    expect(counselorProfileSchema.safeParse({ ...input, price: 1 }).success).toBe(false);
    const link = {
      id: "40000000-0000-4000-8000-000000000001",
      revision: 2,
      label: "소개",
      url: "https://example.invalid/a",
    };
    expect(counselorProfileSchema.parse({ ...input, blogLinks: [link] }).blogLinks).toEqual([link]);
    expect(
      counselorProfileSchema.safeParse({ ...input, blogLinks: [{ ...link, revision: undefined }] })
        .success,
    ).toBe(false);
    expect(counselorProfileSchema.safeParse({ ...input, blogLinks: [link, link] }).success).toBe(
      false,
    );
    expect(
      counselorProfileSchema.safeParse({ ...input, blogLinks: [{ ...link, hidden: false }] })
        .success,
    ).toBe(false);
    expect(
      counselorProfileSchema.safeParse({
        ...input,
        blogLinks: [{ ...link, moderationRevision: 0 }],
      }).success,
    ).toBe(false);
    expect(
      counselorProfileSchema.parse({ ...input, blogLinks: [{ label: link.label, url: link.url }] })
        .blogLinks,
    ).toEqual([{ label: link.label, url: link.url }]);
  });
});
