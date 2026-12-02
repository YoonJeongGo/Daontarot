import { describe, it, expect } from "vitest";
import { emptyOnboardingDraft } from "./onboarding.types";
import {
  onboardingDraftSchema,
  onboardingSaveSchema,
  onboardingSubmitSchema,
  onboardingApproveSchema,
  onboardingReviewSchema,
} from "./onboarding.validation";
const id = "10000000-0000-4000-8000-000000000001";
describe("onboarding validation", () => {
  it("preserves legacy omission, a deliberate clear and both explicit answers", () => {
    expect(onboardingDraftSchema.parse(emptyOnboardingDraft)).not.toHaveProperty(
      "hasConsultationOffice",
    );
    for (const hasConsultationOffice of [true, false, null]) {
      const draft = { ...emptyOnboardingDraft, hasConsultationOffice };
      expect(
        onboardingSaveSchema.parse({ draft, expectedRevision: 1, requestId: id }).draft,
      ).toEqual(draft);
    }
    for (const hasConsultationOffice of ["false", "true", "", 0, 1, [], {}]) {
      expect(
        onboardingDraftSchema.safeParse({ ...emptyOnboardingDraft, hasConsultationOffice }).success,
      ).toBe(false);
    }
  });
  it("supports incomplete drafts but rejects identity injection, unknown fields and unavailable service kinds", () => {
    expect(onboardingDraftSchema.safeParse(emptyOnboardingDraft).success).toBe(true);
    expect(
      onboardingSaveSchema.safeParse({
        draft: emptyOnboardingDraft,
        expectedRevision: 0,
        requestId: id,
        ownerId: id,
      }).success,
    ).toBe(false);
    expect(
      onboardingDraftSchema.safeParse({ ...emptyOnboardingDraft, field: "shaman" }).success,
    ).toBe(false);
    expect(
      onboardingDraftSchema.safeParse({ ...emptyOnboardingDraft, method: "phone" }).success,
    ).toBe(false);
    expect(
      onboardingDraftSchema.safeParse({ ...emptyOnboardingDraft, coordinates: [0, 0] }).success,
    ).toBe(false);
  });
  it("requires submit and approval consent, an explicit positive integer price and a review note", () => {
    expect(
      onboardingSubmitSchema.safeParse({
        applicationId: id,
        expectedRevision: 1,
        requestId: id,
        confirmed: false,
      }).success,
    ).toBe(false);
    const base = {
      applicationId: id,
      expectedRevision: 1,
      price30min: 30000,
      confirmedProfile: true,
      note: "검토 완료",
      requestId: id,
    };
    expect(onboardingApproveSchema.safeParse(base).success).toBe(true);
    for (const price30min of [0, -1, 0.5, 100000001])
      expect(onboardingApproveSchema.safeParse({ ...base, price30min }).success).toBe(false);
    expect(onboardingApproveSchema.safeParse({ ...base, note: "\t\n" }).success).toBe(false);
    expect(onboardingApproveSchema.safeParse({ ...base, confirmedProfile: false }).success).toBe(
      false,
    );
    expect(
      onboardingReviewSchema.safeParse({
        applicationId: id,
        expectedRevision: 1,
        status: "approved",
        note: "검토",
        requestId: id,
      }).success,
    ).toBe(false);
  });
  it("validates private contact formats and limits public input", () => {
    expect(
      onboardingDraftSchema.safeParse({
        ...emptyOnboardingDraft,
        contactEmail: "bad email",
        contactPhone: "전화해 주세요",
      }).success,
    ).toBe(false);
    expect(
      onboardingDraftSchema.safeParse({
        ...emptyOnboardingDraft,
        contactEmail: "synthetic@example.invalid",
        contactPhone: "+82 10-0000-0000",
      }).success,
    ).toBe(true);
    expect(
      onboardingDraftSchema.safeParse({
        ...emptyOnboardingDraft,
        publicIntroduction: "가".repeat(6001),
      }).success,
    ).toBe(false);
  });
  it.each(["address", "addressDetail"] as const)(
    "normalizes optional single-line %s without truncation",
    (key) => {
      const parse = (value: unknown) =>
        onboardingDraftSchema.safeParse({ ...emptyOnboardingDraft, [key]: value });
      expect(onboardingDraftSchema.parse(emptyOnboardingDraft)).not.toHaveProperty(key);
      for (const value of [null, "", "　 "]) expect(parse(value).data?.[key]).toBeNull();
      expect(parse("　 가나다  라  ").data?.[key]).toBe("가나다  라");
      expect(parse("🟨".repeat(200)).data?.[key]).toBe("🟨".repeat(200));
      for (const value of [
        "🟨".repeat(201),
        "가\t",
        "가\n나",
        "\u0085",
        "\u2028",
        "\ud800",
        1,
        {},
        false,
        [],
      ]) {
        expect(parse(value).success).toBe(false);
      }
    },
  );
});
