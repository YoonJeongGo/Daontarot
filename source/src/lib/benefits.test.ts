import { describe, expect, it } from "vitest";
import {
  benefitCouponSchema,
  benefitExchangeSchema,
  benefitNotice,
  benefitPolicySchema,
  benefitViewSearch,
  safeBenefitReadError,
} from "./benefits";
const id = "10000000-0000-4000-8000-000000000001";
describe("benefit input boundary", () => {
  it("validates wallet views and keeps bounded point-history pages only", () => {
    expect(benefitViewSearch({ view: "coupons", ownerId: id, redirectTo: "//outside" })).toEqual({
      view: "coupons",
    });
    expect(benefitViewSearch({ view: ["coupons"] })).toEqual({});
    expect(benefitViewSearch({ view: "//outside" })).toEqual({});
    expect(benefitViewSearch({ view: "points", page: "2", ownerId: id })).toEqual({
      view: "points",
      page: 2,
    });
    for (const invalid of [[2], "1e2", 10001, null, -2, 1.5])
      expect(benefitViewSearch({ view: "points", page: invalid })).toEqual({ view: "points" });
    expect(benefitViewSearch({ view: "coupons", page: 5 })).toEqual({ view: "coupons" });
  });
  it("rejects client balances, prices, owner overrides and non-integer policy values", () => {
    expect(
      benefitExchangeSchema.safeParse({ policyId: id, requestId: id, amount: 0 }).success,
    ).toBe(false);
    expect(
      benefitCouponSchema.safeParse({
        id,
        requestId: id,
        action: "use",
        expectedRevision: 1,
        ownerId: id,
      }).success,
    ).toBe(false);
    expect(
      benefitPolicySchema.safeParse({
        title: "시험",
        attendancePoints: 1.5,
        couponCost: 2,
        totalStock: 1,
        perUserLimit: 1,
        validDays: 1,
      }).success,
    ).toBe(false);
  });
  it("does not expose raw database errors or exception detail", () => {
    expect(benefitNotice("SQL secret internal failure")).not.toContain("secret");
    expect(benefitNotice("BENEFIT_BALANCE")).toContain("부족");
    expect(safeBenefitReadError(new Error(benefitNotice("SUPPORT_AUTH_REQUIRED")))).toBe(
      "다시 로그인해 주세요.",
    );
    expect(safeBenefitReadError(new Error(benefitNotice("SUPPORT_FORBIDDEN")))).toBe(
      "접근 권한이 없어요.",
    );
    expect(safeBenefitReadError(new Error("SUPPORT_FORBIDDEN private SQL"))).toBe(
      "혜택을 불러오지 못했어요. 다시 불러와 주세요.",
    );
    expect(safeBenefitReadError({ message: "접근 권한이 없어요." })).toBe(
      "혜택을 불러오지 못했어요. 다시 불러와 주세요.",
    );
  });
  it("classifies raw HTTP refusals without exposing diagnostic bodies or classifying network failures as permission errors", () => {
    expect(safeBenefitReadError(new Response("private body", { status: 401 }))).toBe(
      "다시 로그인해 주세요.",
    );
    expect(safeBenefitReadError(new Response("private body", { status: 403 }))).toBe(
      "접근 권한이 없어요.",
    );
    for (const status of [404, 429, 500, 503])
      expect(safeBenefitReadError(new Response("private body", { status }))).toBe(
        "혜택을 불러오지 못했어요. 다시 불러와 주세요.",
      );
    expect(safeBenefitReadError(new Error("Unauthorized: arbitrary private detail"))).toBe(
      "혜택을 불러오지 못했어요. 다시 불러와 주세요.",
    );
  });
});
