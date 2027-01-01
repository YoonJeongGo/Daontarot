import { useCallback, useEffect, useRef } from "react";
import { toast } from "@/lib/toast-dedupe";
import { formatBookingDate } from "@/lib/format-booking-date";
import type { AccountBooking } from "@/lib/account-bookings";

// Notices outlive a render, but never their account. Keep the latest navigation
// callback without causing a new list fetch on every router update.
export function useRescheduleNotices(onOpen: (bookingId: string) => void) {
  const open = useRef(onOpen);
  const active = useRef(false);
  const ids = useRef(new Set<string | number>());
  useEffect(() => {
    open.current = onOpen;
  }, [onOpen]);
  useEffect(() => {
    active.current = true;
    const owned = ids.current;
    return () => {
      active.current = false;
      for (const id of owned) if (id !== undefined) toast.dismiss?.(id);
      owned.clear();
    };
  }, []);

  return useCallback((userId: string, bookings: AccountBooking[]) => {
    try {
      const storageKey = `reschedule-seen-${userId}`;
      const seen: Record<string, string> = JSON.parse(localStorage.getItem(storageKey) || "{}");
      const next = { ...seen };
      for (const b of bookings) {
        const status = b.reschedule_status;
        if (!status || seen[b.id] === status) continue;
        next[b.id] = status;
        // The request screen already acknowledged pending changes.
        if (status !== "approved" && status !== "rejected") continue;
        const tName = b.tarotists?.name ?? "타로 선생님";
        const reqTime =
          b.pending_reschedule_date && b.pending_reschedule_time
            ? `${formatBookingDate(b.pending_reschedule_date)} ${b.pending_reschedule_time.slice(0, 5)}`
            : `${formatBookingDate(b.booking_date)} ${b.booking_time.slice(0, 5)}`;
        const onClick = () => {
          if (active.current) open.current(b.id);
        };
        if (status === "approved") {
          ids.current.add(
            toast.success(`${tName} 타로 선생님과의 일정이 ${reqTime}(으)로 변경되었어요`, {
              description: "마이페이지에서 변경된 예약을 확인해보세요.",
              action: { label: "예약 보기", onClick },
            }),
          );
        } else {
          ids.current.add(
            toast.error(`${tName} 타로 선생님 변경 요청이 반려되었어요`, {
              description: `요청하신 ${reqTime} 일정은 진행이 어려워요. 다른 시간으로 다시 요청해주세요.`,
              action: { label: "다시 요청", onClick },
            }),
          );
        }
      }
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // The booking list remains usable when local storage is disabled.
    }
  }, []);
}
