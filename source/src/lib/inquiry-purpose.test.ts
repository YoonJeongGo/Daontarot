import { describe, expect, it } from "vitest";
import {
  inquiryPurposeKinds,
  inquiryPurposeOpenSchema,
  inquiryPurposeUpdateSchema,
  matchesInquiryPurpose,
} from "./inquiry-purpose";
import { inquiryInboxHref, readInquiryInboxSearch } from "./inquiry-inbox-state";
import { resolveLoginRedirect } from "./login-redirect";
const id = "10000000-0000-4000-8000-000000000001";
describe("inquiry purpose input and return destination", () => {
  it.each(inquiryPurposeKinds)(
    "preserves explicit %s selection across the internal login destination",
    (purpose) => {
      const state = readInquiryInboxSearch({ counselorId: id, bookingId: id, purpose });
      const url = inquiryInboxHref(state);
      expect(resolveLoginRedirect(url)).toBe(url);
      expect(
        readInquiryInboxSearch(
          Object.fromEntries(new URL(url, "https://local.invalid").searchParams),
        ).purpose,
      ).toBe(purpose);
    },
  );
  it("does not infer a purpose and rejects unsupported methods or caller-owned identity fields", () => {
    expect(readInquiryInboxSearch({ purpose: "telephone" }).purpose).toBeUndefined();
    expect(readInquiryInboxSearch({}).purpose).toBeUndefined();
    const base = { counselorId: id, purpose: "usage", requestId: id };
    expect(inquiryPurposeOpenSchema.parse(base).bookingId).toBeNull();
    for (const patch of [
      { purpose: "phone" },
      { actorId: id },
      { method: "visit" },
      { requestId: "bad" },
      { bookingId: "private" },
    ])
      expect(inquiryPurposeOpenSchema.safeParse({ ...base, ...patch }).success).toBe(false);
    for (const expectedRevision of [-1, 1.5, 2147483648])
      expect(
        inquiryPurposeUpdateSchema.safeParse({
          roomId: id,
          purpose: "usage",
          requestId: id,
          expectedRevision,
        }).success,
      ).toBe(false);
  });
  it("compares the current response rather than assuming replayed creation kept the old choice", () => {
    const value = {
      kind: "usage" as const,
      bookingId: null,
      revision: 3,
      updatedAt: "2026-10-29T00:00:00Z",
    };
    expect(matchesInquiryPurpose(value, "usage", null)).toBe(true);
    expect(matchesInquiryPurpose(value, "phone_availability", null)).toBe(false);
    expect(matchesInquiryPurpose(value, "usage", id)).toBe(false);
    expect(matchesInquiryPurpose(null, "usage", null)).toBe(false);
  });
});
