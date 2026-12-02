import { describe, expect, it } from "vitest";
import { parseSupportDocumentSearch, supportDocumentReturn } from "./support-document-navigation";
describe("FAQ navigation contract", () => {
  it("roundtrips filters and the expanded answer without accepting a destination", () => {
    const id = "12345678-1234-4000-8000-123456789abc";
    const value = parseSupportDocumentSearch({
      query: " 입점 준비 ",
      page: "2",
      purpose: "onboarding",
      open: id,
      redirect: "https://example.invalid",
    });
    expect(value).toEqual({ query: "입점 준비", page: 2, purpose: "onboarding", open: id });
    const url = new URL(supportDocumentReturn("/help", value), "http://127.0.0.1");
    expect(url.pathname).toBe("/help");
    expect(parseSupportDocumentSearch(Object.fromEntries(url.searchParams))).toEqual(value);
    expect(url.searchParams.has("redirect")).toBe(false);
  });
  it("bounds malformed query fields and rejects an unrecognized purpose or answer ID", () => {
    expect(
      parseSupportDocumentSearch({
        query: "x".repeat(101),
        page: "1e9",
        purpose: ["booking"],
        open: "//example.invalid",
      }),
    ).toEqual({ query: "x".repeat(100), page: 1, purpose: "all" });
    expect(parseSupportDocumentSearch({ page: 10001, purpose: "counselor" })).toEqual({
      query: "",
      page: 1,
      purpose: "all",
    });
    expect(supportDocumentReturn("/counselor-guide", parseSupportDocumentSearch({}))).toBe(
      "/counselor-guide",
    );
  });
});
