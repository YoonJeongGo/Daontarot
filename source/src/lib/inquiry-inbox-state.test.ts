import { describe, expect, it } from "vitest";
import { inquiryInboxHref, readInquiryInboxSearch } from "./inquiry-inbox-state";
import { inquiryInboxSchema } from "./inquiry-chat";
describe("inquiry inbox URL and caller input boundaries", () => {
  it("restores valid query, status, page, scroll position and optional inquiry destination", () => {
    const state = readInquiryInboxSearch({
      query: "  합성 상대  ",
      status: "confirmed",
      page: "3",
      position: "916",
      counselorId: "11111111-1111-4111-8111-111111111111",
      unrelated: "ignored",
    });
    expect(state).toMatchObject({
      query: "합성 상대",
      status: "confirmed",
      page: 3,
      position: 916,
    });
    const url = new URL(inquiryInboxHref(state), "https://local.invalid");
    expect(readInquiryInboxSearch(Object.fromEntries(url.searchParams))).toEqual(state);
  });
  it.each([undefined, null, "oops", -1, 0, 1.5, "1e2", [2], 1001])(
    "safely resets malformed page %s",
    (page) => {
      expect(readInquiryInboxSearch({ page }).page).toBe(1);
    },
  );
  it("rejects unknown status, oversized search, nonfinite position and invalid UUIDs", () => {
    expect(
      readInquiryInboxSearch({
        status: "paid",
        query: "x".repeat(81),
        position: Infinity,
        counselorId: "other",
        bookingId: "https://outside.invalid",
      }),
    ).toEqual(readInquiryInboxSearch({}));
    expect(inquiryInboxHref(readInquiryInboxSearch({}))).toBe("/messages");
  });
  it("has no caller-controlled actor, counts or room classification fields", () => {
    expect(inquiryInboxSchema.parse({ query: " x ", status: "cancelled", page: 2 })).toEqual({
      query: "x",
      status: "cancelled",
      page: 2,
    });
    for (const extra of [
      { actorId: "foreign" },
      { counts: {} },
      { status: "paid" },
      { position: 2 },
      { page: 0 },
    ])
      expect(inquiryInboxSchema.safeParse({ ...extra }).success).toBe(false);
  });
});
