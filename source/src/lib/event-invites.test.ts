import { describe, expect, it } from "vitest";
import { inviteSearch, inviteHref, inviteJoinSchema, inviteChangeSchema } from "./event-invites";
describe("event invite input and safe destinations", () => {
  it("preserves only exact opaque invite codes and valid list context", () => {
    const code = "a".repeat(32),
      search = { phase: "ongoing" as const, query: "별빛", page: 2 };
    expect(inviteSearch({ invite: code, next: "https://evil.invalid" })).toEqual({ invite: code });
    for (const invite of ["//evil.invalid", "A".repeat(32), "a".repeat(33), null, [code]])
      expect(inviteSearch({ invite })).toEqual({});
    const url = new URL(
      inviteHref("10000000-0000-4000-8000-000000000001", search, code),
      "https://local.invalid",
    );
    expect(url.origin).toBe("https://local.invalid");
    expect(url.searchParams.get("invite")).toBe(code);
    expect(url.searchParams.get("query")).toBe("별빛");
    expect(url.searchParams.get("page")).toBe("2");
  });
  it("rejects forged owner/role/reward fields and empty cancellation reason", () => {
    const data = {
      eventId: "10000000-0000-4000-8000-000000000001",
      code: "a".repeat(32),
      ruleVersion: "event-invite-local-v1",
      publicationRevision: 1,
      requestId: "10000000-0000-4000-8000-000000000002",
    };
    expect(inviteJoinSchema.safeParse(data).success).toBe(true);
    for (const extra of [{ ownerId: data.eventId }, { admin: true }, { reward: 1 }])
      expect(inviteJoinSchema.safeParse({ ...data, ...extra }).success).toBe(false);
    expect(
      inviteChangeSchema.safeParse({
        id: data.eventId,
        revision: 1,
        reason: "  ",
        requestId: data.requestId,
      }).success,
    ).toBe(false);
  });
});
