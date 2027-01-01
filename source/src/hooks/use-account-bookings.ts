import { useEffect, useState } from "react";
import {
  applyBookingEvent,
  listAccountBookings,
  subscribeAccountBookings,
  type AccountBooking,
} from "@/lib/account-bookings";
import { useCancelBooking } from "@/hooks/use-cancel-booking";

export function useAccountBookings(
  userId: string | undefined,
  onLoaded: (userId: string, rows: AccountBooking[]) => void,
) {
  const [bookings, setBookings] = useState<AccountBooking[]>([]);
  const [bookingStatus, setBookingStatus] = useState<"loading" | "error" | "ready">("loading");
  const [bookingRetry, setBookingRetry] = useState(0);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setBookingStatus("loading");
    void listAccountBookings(userId)
      .then((rows) => {
        if (cancelled) return;
        setBookings(rows);
        setBookingStatus("ready");
        onLoaded(userId, rows);
      })
      .catch(() => {
        if (!cancelled) setBookingStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [userId, bookingRetry, onLoaded]);

  useEffect(() => {
    if (!userId) return;
    return subscribeAccountBookings(userId, (event) => {
      setBookings((rows) => applyBookingEvent(rows, event));
    });
  }, [userId]);

  // 취소 플로우 — 공통 훅으로 관리
  const cancel = useCancelBooking({
    analyticsSource: "mypage",
    onOptimisticUpdate: (bookingId, result) => {
      setBookings((prev) =>
        prev.map((b) =>
          b.id === bookingId
            ? {
                ...b,
                status: "cancelled",
                refund_amount: result.refundAmount,
                refund_policy_applied: result.refundPolicy,
                cancelled_at: result.cancelledAt,
              }
            : b,
        ),
      );
    },
    onAfterRefetch: (_bookingId, fresh) => {
      if (fresh) {
        const f = fresh as AccountBooking;
        setBookings((prev) => prev.map((b) => (b.id === f.id ? f : b)));
      }
    },
  });

  return { bookings, bookingStatus, cancel, retryBookings: () => setBookingRetry((n) => n + 1) };
}
