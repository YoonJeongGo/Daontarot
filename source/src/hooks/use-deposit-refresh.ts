import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { depositReview, type DepositFields } from "@/lib/deposit-review";

// Realtime is optional. While a transfer is being reconciled, also recover on
// reconnect, browser focus and periodic reads. Do not replace newer events.
export function useDepositRefresh<T extends DepositFields & { id: string }>(
  userId: string | undefined,
  booking: T | null,
  setBooking: React.Dispatch<React.SetStateAction<T | null>>,
) {
  useEffect(() => {
    if (!userId || !booking || !depositReview(booking)) return;
    let closed = false,
      busy = false;
    const check = async () => {
      if (busy || closed || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const { data, error } = await supabase
          .from("bookings")
          .select(
            "id,status,paid_at,payment_status,payment_route,confirmation_basis,deposit_reported_at,deposit_flagged_at,refund_amount",
          )
          .eq("id", booking.id)
          .eq("user_id", userId)
          .maybeSingle();
        if (closed || error || data?.id !== booking.id) return;
        if (data.status === "pending_payment" && !depositReview(data)) return;
        setBooking((prev) => (prev === booking ? { ...prev, ...data } : prev));
      } catch {
        // Keep the last acknowledged report locked while offline.
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(check, 8000);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      closed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [booking, userId, setBooking]);
}
