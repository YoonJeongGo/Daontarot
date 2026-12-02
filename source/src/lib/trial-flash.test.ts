import { describe, expect, it } from "vitest";
import {
  trialFlashClaimSchema,
  trialFlashSaveSchema,
  trialFlashError,
  safeTrialFlashReadError,
} from "./trial-flash";
const id = "10000000-0000-4000-8000-000000000001";
describe("trial inventory strict caller input", () => {
  it("never accepts a client price, identity, product or payment field on a claim", () => {
    const claim = { saleId: id, quantity: 1, requestId: id };
    expect(trialFlashClaimSchema.parse(claim)).toEqual(claim);
    for (const field of ["price", "ownerId", "productCode", "paymentKey"])
      expect(trialFlashClaimSchema.safeParse({ ...claim, [field]: 0 }).success).toBe(false);
    for (const quantity of [0, 1.5, 21, NaN])
      expect(trialFlashClaimSchema.safeParse({ ...claim, quantity }).success).toBe(false);
  });
  it("bounds explicit trial policy fields without silently choosing operating defaults", () => {
    const input = {
      id: null,
      previousId: null,
      counselorId: id,
      title: "시험",
      startsAt: "2099-01-01T01:00:00Z",
      endsAt: "2099-01-01T02:00:00Z",
      trialPrice: 1000,
      totalStock: 1,
      perUserLimit: 1,
      holdMinutes: 2,
      revision: 0,
      requestId: id,
    };
    expect(trialFlashSaveSchema.parse(input)).toEqual(input);
    for (const values of [
      { holdMinutes: 0 },
      { totalStock: 0 },
      { trialPrice: -1 },
      { endsAt: input.startsAt },
      { method: "phone" },
    ])
      expect(trialFlashSaveSchema.safeParse({ ...input, ...values }).success).toBe(false);
  });
  it("preserves safe read notices while masking private SQL and transport errors", () => {
    expect(trialFlashError("FLASH_USER_LIMIT")).toContain("1인 신청 수량");
    expect(safeTrialFlashReadError(new Error("지금 신청할 수 없는 시험 특가예요."))).toBe(
      "지금 신청할 수 없는 시험 특가예요.",
    );
    expect(safeTrialFlashReadError(new Error("계정이 변경되었습니다."))).toBe(
      "다시 로그인해 주세요.",
    );
    expect(
      safeTrialFlashReadError(new Error("private.trial_flash_claims secret-token")),
    ).not.toMatch(/private|secret/);
  });
});
