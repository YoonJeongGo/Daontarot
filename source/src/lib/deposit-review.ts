// A transfer report is a request for verification. Never infer receipt from the depositor's name.
export type DepositFields = {
  status: string;
  payment_route?: string | null;
  confirmation_basis?: string | null;
  payment_environment?: string | null;
  payment_status?: string | null;
  paid_at?: string | null;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  refund_amount?: number | null;
};

export function depositReview(b: DepositFields) {
  if (b.payment_status === "refunded") return null;
  const legacyPending =
    b.status === "confirmed" &&
    b.payment_route === "self_report" &&
    (!b.payment_environment || b.payment_environment === "live") &&
    b.confirmation_basis !== "bank_verified";
  if (b.status !== "pending_payment" && !legacyPending) return null;
  if (b.deposit_flagged_at) return "입금 내역 확인 필요";
  if (legacyPending || b.deposit_reported_at || b.paid_at || b.payment_status === "paid")
    return "입금 확인 중";
  return null;
}

export function refundLabel(b: DepositFields) {
  if (b.payment_status === "refunded") return "환불 완료";
  if (b.status === "cancelled" && (b.refund_amount ?? 0) > 0) return "환불 승인 · 송금 대기";
  return null;
}

export function canReportDeposit(b: DepositFields) {
  return (
    b.status === "pending_payment" &&
    !depositReview(b) &&
    (!b.payment_route || b.payment_route === "self_report") &&
    (!b.payment_status || b.payment_status === "unpaid")
  );
}

export function paidBooking(b: DepositFields) {
  return (
    !depositReview(b) &&
    (b.status === "confirmed" || b.status === "completed") &&
    (b.payment_status === "paid" || b.payment_status == null) &&
    !!b.paid_at
  );
}

// Realtime confirmation or cancellation may arrive before the report request returns.
export function acceptReport<T extends DepositFields & { id: string }>(
  booking: T | null,
  result: import("./report-payment.functions").ReportPaymentResult,
) {
  if (
    !booking ||
    booking.id !== result.bookingId ||
    booking.status !== "pending_payment" ||
    booking.payment_status === "refunded"
  )
    return booking;
  return {
    ...booking,
    status: result.status,
    confirmation_basis: result.paidAt ? "bank_verified" : "self_report",
    paid_at: result.paidAt,
    payment_status: result.paidAt ? "paid" : "unpaid",
    deposit_reported_at: result.reportedAt,
    depositor_name: result.depositorName,
  };
}

// Database slots use Korean local time. A bank report must arrive before
// both the payment deadline (when supplied) and the reserved start.
export function reportDeadline(booking: {
  booking_date: string;
  booking_time: string;
  payment_due_at?: string | null;
  is_instant?: boolean;
}) {
  const start = Date.parse(booking.booking_date + "T" + booking.booking_time + "+09:00");
  const due = booking.payment_due_at
    ? Date.parse(booking.payment_due_at)
    : booking.is_instant
      ? 0
      : Infinity;
  return Math.min(start, due);
}
