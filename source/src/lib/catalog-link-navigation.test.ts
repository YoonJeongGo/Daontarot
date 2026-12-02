import { describe, expect, it } from "vitest";
import { catalogLinkReportReturn, parseCatalogLinkReportSearch } from "./catalog-link-navigation";
import { resolveLoginRedirect } from "./login-redirect";
const counselor = "10000000-0000-4000-8000-000000000001",
  link = "20000000-0000-4000-8000-000000000001";
describe("link-specific login return", () => {
  it("keeps the exact counselor/link/version, without embedding an external destination", () => {
    const value = catalogLinkReportReturn(counselor, link, 3);
    expect(value).toBe(`/counselors/${counselor}?reportLink=${link}&reportRevision=3`);
    expect(resolveLoginRedirect(value)).toBe(value);
    expect(
      parseCatalogLinkReportSearch({
        reportLink: link,
        reportRevision: "3",
        url: "https://example.invalid",
      }),
    ).toEqual({ reportLink: link, reportRevision: 3 });
  });
  it.each(["https://example.invalid", "//example.invalid", "bad", "<script>"])(
    "ignores an invalid target %s",
    (reportLink) => {
      expect(parseCatalogLinkReportSearch({ reportLink, reportRevision: 1 })).toEqual({});
    },
  );
  it.each(["-1", "1.1", "Infinity", 2 ** 54, [], null])(
    "does not adopt invalid version %s",
    (reportRevision) => {
      expect(parseCatalogLinkReportSearch({ reportLink: link, reportRevision })).toEqual({});
    },
  );
  it("removes ambiguous duplicate targets on login return", () => {
    expect(
      resolveLoginRedirect(
        `/counselors/${counselor}?reportLink=${link}&reportLink=${link}&reportRevision=3`,
      ),
    ).toBe(`/counselors/${counselor}`);
    expect(catalogLinkReportReturn("//outside", link, 1)).toBe("/counselors");
  });
});
