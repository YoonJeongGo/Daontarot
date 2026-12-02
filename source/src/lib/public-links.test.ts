import { describe, expect, it, vi } from "vitest";
import { getPublicLinks, publicPhoneLink } from "./public-links";

describe("owner supplied support telephone", () => {
  it("uses a stable public policy route unless an owner has provided an HTTPS destination", () => {
    try {
      vi.stubEnv("VITE_TERMS_URL", "");
      vi.stubEnv("VITE_PRIVACY_URL", "http://example.invalid/privacy");
      expect(getPublicLinks()).toMatchObject({
        terms: "/policies?policy=terms",
        privacy: "/policies?policy=privacy",
      });
      vi.stubEnv("VITE_TERMS_URL", "https://example.invalid/terms");
      expect(getPublicLinks().terms).toBe("https://example.invalid/terms");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("accepts plain local or international numbers and ignores addresses, dial commands and extensions", () => {
    expect(publicPhoneLink("+1 202-555-0100")).toBe("tel:+12025550100");
    for (const invalid of [
      undefined,
      "",
      "123",
      " +1 202-555-0100;ext=2",
      "tel:020000000",
      "1234567#",
      "*1234567",
      "1234567\n9",
      "https://example.invalid",
    ]) {
      expect(publicPhoneLink(invalid)).toBeUndefined();
    }
  });
  it("shows only the configured public destination", () => {
    try {
      vi.stubEnv("VITE_PUBLIC_SUPPORT_PHONE", "");
      expect(getPublicLinks().supportPhone).toBeUndefined();
      vi.stubEnv("VITE_PUBLIC_SUPPORT_PHONE", "202 555 0100");
      expect(getPublicLinks().supportPhone).toBe("tel:2025550100");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
