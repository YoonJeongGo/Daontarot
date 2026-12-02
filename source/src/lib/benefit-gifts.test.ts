import { describe, expect, it } from "vitest";
import { giftNotice, giftRespondSchema, giftSendSchema, parseGiftSearch } from "./benefit-gifts";
import { resolveLoginRedirect } from "./login-redirect";
const id = "10000000-0000-4000-8000-000000000001";
describe("gift input boundary", () => {
  it("normalizes the two safe mailbox dimensions without including recipients or coupon identifiers", () => {
    expect(parseGiftSearch({ scope: "sent", page: 4, recipientId: id })).toEqual({
      scope: "sent",
      page: 4,
    });
    expect(resolveLoginRedirect("/gifts?scope=sent&page=2&recipientId=other&note=private")).toBe(
      "/gifts?scope=sent&page=2",
    );
    expect(resolveLoginRedirect("/gifts?scope=sent&scope=received&page=4")).toBe("/gifts?page=4");
    expect(resolveLoginRedirect("/gifts?scope=sent&page=2&page=3")).toBe("/gifts?scope=sent");
    expect(resolveLoginRedirect("/gifts?scope=sent&page=10001")).toBe("/gifts?scope=sent");
    expect(resolveLoginRedirect("/gifts?scope=received&page=1")).toBe("/gifts");
  });
  it("refuses forged sender, amounts, ownership and unsupported state changes", () => {
    const send = { couponId: id, recipientId: id, expectedRevision: 1, requestId: id };
    expect(giftSendSchema.safeParse({ ...send, senderId: id }).success).toBe(false);
    expect(giftSendSchema.safeParse({ ...send, amount: 100 }).success).toBe(false);
    expect(
      giftRespondSchema.safeParse({ id, action: "refund", expectedRevision: 1, requestId: id })
        .success,
    ).toBe(false);
  });
  it("does not return raw SQL or sensitive details in a failure notice", () => {
    expect(giftNotice("internal secret email failure")).not.toMatch(/secret|email/);
    expect(giftNotice("GIFT_CONFLICT")).toContain("변경");
  });
});
