import { useEffect, useState } from "react";
import {
  canReportDeposit,
  canSubmitReport,
  checkoutStage,
  depositReview,
  type CheckoutFields,
} from "@/lib/deposit-review";

// One clock per checkout. Instant transfers also show a countdown during verification.
export function useCheckoutStatus(booking: CheckoutFields | null) {
  const [now, setNow] = useState(Date.now);
  const awaiting = !!booking && canReportDeposit(booking);
  const review = booking && depositReview(booking);
  const verifyBy =
    review && booking?.is_instant
      ? booking.booking_date + "T" + booking.booking_time + "+09:00"
      : null;
  useEffect(() => {
    if (!awaiting && !verifyBy) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [awaiting, verifyBy]);
  return {
    now,
    awaiting,
    review,
    verifyBy,
    overdue: !!booking && awaiting && !canSubmitReport(booking, now),
    paymentStage: checkoutStage(booking),
  };
}
