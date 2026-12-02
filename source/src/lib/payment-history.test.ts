import { describe, expect, it } from "vitest";
import {
  parsePaymentHistorySearch,
  paymentEvidenceLabel,
  paymentHistoryDateBounds,
  paymentHistoryDefaults,
  paymentHistoryQuerySchema,
  paymentHistoryUrl,
  refundEvidenceLabel,
  safePaymentHistoryReturn,
} from "./payment-history";
import { resolveLoginRedirect } from "./login-redirect";

describe("personal history navigation and evidence labels", () => {
  it("preserves filters and page through a local login and detail return", () => {
    const query = {
      ...paymentHistoryDefaults,
      from: "2026-10-31",
      to: "2026-11-02",
      status: "paid" as const,
      environment: "live" as const,
      page: 2,
    };
    const url = paymentHistoryUrl(query);
    expect(
      parsePaymentHistorySearch(
        Object.fromEntries(new URL(url, "https://local.invalid").searchParams),
      ),
    ).toEqual(query);
    expect(resolveLoginRedirect(url)).toBe(url);
    const detail =
      "/booking/10000000-0000-4000-8000-000000000001?" +
      new URLSearchParams({ historyReturn: url });
    expect(
      new URL(resolveLoginRedirect(detail)!, "https://local.invalid").searchParams.get(
        "historyReturn",
      ),
    ).toBe(url);
  });
  it.each([
    "//outside.invalid/payments/history",
    "https://[",
    "//[",
    "/payments%2fhistory",
    "/payments/history%2felse",
    "https://outside.invalid/payments/history",
    "/payments/history-else",
    "/payments/history?return=https://outside.invalid",
    "/payments/history?page=1&page=2",
    "/payments/history#secret",
    "/payments\\history",
    "/payments/history\n",
  ])("rejects an unsafe list return %s", (url) =>
    expect(safePaymentHistoryReturn(url)).toBeUndefined(),
  );
  it("does not accept an array or non-string return", () => {
    expect(safePaymentHistoryReturn(["/payments/history"])).toBeUndefined();
    expect(safePaymentHistoryReturn({ to: "/payments/history" })).toBeUndefined();
  });
  it("sanitizes invalid dates, enums and page without accepting unknown fields", () => {
    expect(
      parsePaymentHistorySearch({
        from: "2026-02-30",
        status: "admin",
        environment: "other",
        page: "1e3",
        ownerId: "another",
      }),
    ).toEqual(paymentHistoryDefaults);
    expect(
      paymentHistoryQuerySchema.safeParse({ ...paymentHistoryDefaults, userId: "another" }).success,
    ).toBe(false);
    expect(
      paymentHistoryQuerySchema.safeParse({
        ...paymentHistoryDefaults,
        from: "2026-11-03",
        to: "2026-11-02",
      }).success,
    ).toBe(false);
    expect(parsePaymentHistorySearch({ page: "10001" }).page).toBe(1);
  });
  it("uses inclusive Korean calendar days with an exclusive next-day limit", () => {
    expect(
      paymentHistoryDateBounds({ ...paymentHistoryDefaults, from: "2026-10-31", to: "2026-10-31" }),
    ).toEqual({ from: "2026-10-30T15:00:00.000Z", until: "2026-10-31T15:00:00.000Z" });
  });
  it("distinguishes reported, unverified, simulation and provider test evidence", () => {
    expect(
      paymentEvidenceLabel({
        payment_environment: "live",
        confirmation_basis: "unverified_legacy",
      }),
    ).toBe("결제 확인 근거 미확인");
    expect(
      paymentEvidenceLabel({ payment_environment: "live", confirmation_basis: "self_report" }),
    ).toContain("신고");
    expect(
      paymentEvidenceLabel({
        payment_environment: "simulation",
        confirmation_basis: "simulator_verified",
      }),
    ).toBe("모의 시험 기록");
    expect(
      paymentEvidenceLabel({
        payment_environment: "provider_test",
        confirmation_basis: "provider_verified",
      }),
    ).toBe("결제사 시험 기록");
  });
  it("does not treat a stored refund amount or a lone refund status as completion", () => {
    expect(
      refundEvidenceLabel({ payment_status: "paid", refund_amount: 5000, refunded_at: null }),
    ).toContain("완료 미확인");
    expect(
      refundEvidenceLabel({ payment_status: "refunded", refund_amount: 5000, refunded_at: null }),
    ).toContain("완료 미확인");
    expect(
      refundEvidenceLabel({
        payment_status: "refunded",
        refund_amount: 5000,
        refunded_at: "2026-11-03T00:00:00Z",
      }),
    ).toBe("환불 완료 기록");
  });
});
