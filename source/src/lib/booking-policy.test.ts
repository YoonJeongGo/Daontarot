import { describe, expect, it } from "vitest";
import {
  cancellationPreview,
  getHoursUntilStart,
  needsDepositSupport,
  withinCancellationWindow,
} from "./booking-cancellation";
import {
  acceptReport,
  canSubmitReport,
  checkoutStage,
  depositReportInput,
  refundLabel,
} from "./deposit-review";

const booking = {
  id: "appointment",
  booking_date: "2027-02-01",
  booking_time: "09:30:00",
  price: 35000,
  paid_at: null,
  status: "pending_payment",
};
const payment = {
  ...booking,
  paid_at: "2027-01-29T00:00:00Z",
  status: "confirmed",
  payment_status: "paid",
};

describe("Korean appointment time and refund preview", () => {
  const boundary = Date.parse("2027-01-31T00:30:00Z");

  it.each(["09:30", "09:30:00"])("includes the 24-hour boundary for %s", (booking_time) => {
    const paid = { ...payment, booking_time };
    expect(getHoursUntilStart(paid, boundary)).toBe(24);
    expect(withinCancellationWindow(paid, boundary)).toBe(true);
    expect(cancellationPreview(paid, boundary)).toMatchObject({ kind: "full", amount: 35000 });
    expect(cancellationPreview(paid, boundary + 1)).toMatchObject({ kind: "none", amount: 0 });
    expect(withinCancellationWindow(paid, boundary + 1)).toBe(false);
  });

  it("does not promise a refund on an unpaid or invalid booking", () => {
    expect(cancellationPreview(booking, boundary)).toMatchObject({ kind: "not_paid", amount: 0 });
    expect(cancellationPreview({ ...payment, booking_date: "invalid" }, boundary).amount).toBe(0);
  });

  it("routes reported and disputed deposits to support until verified", () => {
    expect(needsDepositSupport(booking)).toBe(false);
    expect(needsDepositSupport({ ...booking, deposit_reported_at: "reported" })).toBe(true);
    expect(needsDepositSupport({ ...booking, deposit_flagged_at: "disputed" })).toBe(true);
    expect(needsDepositSupport({ ...payment, deposit_reported_at: "reported" })).toBe(false);
  });

  it("keeps refund approval separate from a completed transfer", () => {
    const approved = { ...payment, status: "cancelled", refund_amount: 35000 };
    expect(refundLabel(approved)).toBe("환불 승인 · 송금 대기");
    expect(refundLabel({ ...approved, payment_status: "refunded" })).toBe("환불 완료");
  });
});

describe("deposit report lifecycle", () => {
  const report = {
    ok: true,
    bookingId: booking.id,
    status: "pending_payment",
    paidAt: null,
    reportedAt: "2027-01-30T09:00:00Z",
    depositorName: "다온",
    alreadyReported: false,
  } as const;
  it("requires a due date on instant transfers, and stops at the earlier deadline", () => {
    const start = Date.parse("2027-02-01T00:30:00Z");
    expect(canSubmitReport(booking, start - 1)).toBe(true);
    expect(canSubmitReport({ ...booking, is_instant: true }, start - 1)).toBe(false);
    expect(canSubmitReport({ ...booking, payment_due_at: "2027-02-02T00:00:00Z" }, start)).toBe(
      false,
    );
    const instant = { ...booking, is_instant: true, payment_due_at: "2027-02-01T00:20:00Z" };
    expect(canSubmitReport(instant, start - 600001)).toBe(true);
    expect(canSubmitReport(instant, start - 600000)).toBe(false);
    expect(canSubmitReport({ ...booking, payment_due_at: "bad date" }, start - 1)).toBe(false);
  });
  it("a report blocks duplicate submission without proving payment", () => {
    expect(checkoutStage(booking)).toBe("awaiting_deposit");
    const waiting = acceptReport(booking, report)!;
    expect(checkoutStage(waiting)).toBe("verifying");
    expect(canSubmitReport(waiting, 0)).toBe(false);
    expect(checkoutStage(payment)).toBe("confirmed");
    expect(checkoutStage({ ...payment, payment_status: "refunded" })).toBe("cancelled");
  });
  it("ignores a late report after a state or account change", () => {
    for (const current of [
      payment,
      { ...booking, status: "cancelled" },
      { ...booking, payment_status: "refunded" },
      { ...booking, id: "other" },
    ])
      expect(acceptReport(current, report)).toBe(current);
    expect(acceptReport(null, report)).toBeNull();
  });
  it("normalizes the same input on the form and the server", () => {
    expect(depositReportInput("  다온 ", " ")).toEqual({ depositorName: "다온", memo: null });
    expect(depositReportInput("가".repeat(30), "나".repeat(500))).not.toHaveProperty("error");
    expect(depositReportInput("가".repeat(31), null)).toHaveProperty("error");
    expect(depositReportInput("다온", "나".repeat(501))).toHaveProperty("error");
    expect(depositReportInput({}, null)).toHaveProperty("error");
  });
});
