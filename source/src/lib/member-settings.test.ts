import { describe, it, expect, vi } from "vitest";
import {
  preferenceSchema,
  withdrawalCreateSchema,
  withdrawalReviewSchema,
  memberValidate,
} from "./member-settings.validation";
import {
  prepareAppleManualLink,
  socialConnectionStatus,
  type VerifiedManualLinkConfiguration,
} from "./social-connection";
const id = "10000000-0000-4000-8000-000000000001";
describe("member validation and social-link boundary", () => {
  it("requires explicit consent, real booleans, no owner/role injection, and no destructive review status", () => {
    expect(
      withdrawalCreateSchema.safeParse({ reason: "신청", requestId: id, confirmed: false }).success,
    ).toBe(false);
    expect(
      withdrawalReviewSchema.safeParse({
        withdrawalId: id,
        status: "deleted",
        note: "삭제",
        expectedRevision: 1,
        requestId: id,
      }).success,
    ).toBe(false);
    expect(
      preferenceSchema.safeParse({
        bookingEmail: true,
        readingEmail: true,
        marketingEmail: "true",
        expectedActor: id,
        expectedRevision: 0,
        requestId: id,
      }).success,
    ).toBe(false);
    expect(
      preferenceSchema.safeParse({
        bookingEmail: true,
        readingEmail: true,
        marketingEmail: true,
        expectedActor: id,
        expectedRevision: 0,
        requestId: id,
        userId: id,
      }).success,
    ).toBe(false);
    expect(() =>
      memberValidate(withdrawalCreateSchema, { reason: "\t\n", requestId: id, confirmed: true }),
    ).toThrow("입력");
  });
  it("reports provider identity only and keeps both additional providers blocked", () => {
    const state = socialConnectionStatus([{ provider: "apple" }, { provider: "email" }]);
    expect(state.map((item) => [item.provider, item.linked, item.status])).toEqual([
      ["apple", true, "BLOCKED"],
      ["naver", false, "BLOCKED"],
    ]);
    expect(state[1].strategy).toBe("dedicated_provider_adapter");
  });
  const config: VerifiedManualLinkConfiguration = {
    enabled: true,
    ownedProviderVerified: true,
    manualLinkingVerified: true,
    callbackAccountBindingVerified: true,
    callbackUrl: "https://example.invalid/account-settings",
    appOrigin: "https://example.invalid",
  };
  function client(userId = id) {
    return {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: userId } }, error: null }),
        linkIdentity: vi.fn().mockResolvedValue({ data: {} }),
      },
    };
  }
  it("does not call an external adapter until every setup and explicit-owner gate is true", async () => {
    const c = client();
    for (const key of [
      "enabled",
      "ownedProviderVerified",
      "manualLinkingVerified",
      "callbackAccountBindingVerified",
    ] as const)
      await expect(
        prepareAppleManualLink(c, { ...config, [key]: false }, id, true),
      ).rejects.toThrow("SOCIAL_LINK_BLOCKED");
    await expect(prepareAppleManualLink(c, config, id, false)).rejects.toThrow(
      "SOCIAL_EXPLICIT_OWNER_REQUIRED",
    );
    expect(c.auth.getUser).not.toHaveBeenCalled();
    expect(c.auth.linkIdentity).not.toHaveBeenCalled();
  });
  it("rejects changed accounts and uses manual linkIdentity only, never email matching or sign in", async () => {
    const changed = client("another-user");
    await expect(prepareAppleManualLink(changed, config, id, true)).rejects.toThrow(
      "SOCIAL_ACCOUNT_CHANGED",
    );
    expect(changed.auth.linkIdentity).not.toHaveBeenCalled();
    const c = client();
    await prepareAppleManualLink(c, config, id, true);
    expect(c.auth.linkIdentity).toHaveBeenCalledWith({
      provider: "apple",
      options: { redirectTo: config.callbackUrl, skipBrowserRedirect: true },
    });
  });
  it.each([
    "https://untrusted.invalid/account-settings",
    "https://example.invalid/login",
    "https://example.invalid/account-settings?next=/admin",
    "https://example.invalid/account-settings#token",
    "http://example.invalid/account-settings",
  ])("rejects callback %s before provider execution", async (callbackUrl) => {
    const c = client();
    await expect(prepareAppleManualLink(c, { ...config, callbackUrl }, id, true)).rejects.toThrow(
      "SOCIAL_CALLBACK_INVALID",
    );
    expect(c.auth.linkIdentity).not.toHaveBeenCalled();
  });
});
