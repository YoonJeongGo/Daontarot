import { isPastBookingSlot, normalizeTime } from "@/lib/booking-slots";
import { parseYmd } from "@/lib/format-booking-date";
import type { BookingForChange } from "@/lib/account-bookings";

export function rescheduleErrorMessage(message: string | undefined, fallback: string) {
  if (message?.includes("no longer available") || message?.includes("bookings_unique_active_slot"))
    return "방금 다른 분이 예약한 시간이에요. 다른 시간을 선택해주세요.";
  if (message?.includes("in the past")) return "지난 시간으로는 변경할 수 없어요";
  return fallback;
}

type SlotSelection = {
  booking: Pick<BookingForChange, "booking_date" | "booking_time">;
  date: string;
  time: string;
  daySlots: readonly string[];
  bookedTimes: readonly string[];
};

export function sameSlot(booking: SlotSelection["booking"], date: string, time: string) {
  return date === booking.booking_date && time === normalizeTime(booking.booking_time);
}

// The current slot remains selectable in the calendar. Submitting it is a separate no-op.
export function slotProblem({ booking, date, time, daySlots, bookedTimes }: SlotSelection) {
  if (!parseYmd(date)) return "invalid";
  if (isPastBookingSlot(date, time)) return "past";
  if (!daySlots.includes(time)) return "unavailable";
  if (sameSlot(booking, date, time)) return "same";
  if (bookedTimes.includes(time)) return "booked";
  return null;
}

export function alreadyRequested(booking: BookingForChange, date: string, time: string) {
  return (
    booking.status === "confirmed" &&
    booking.reschedule_status === "pending" &&
    booking.pending_reschedule_date === date &&
    normalizeTime(booking.pending_reschedule_time ?? "") === time
  );
}

// Compare the original total with a quote for the same party and duration.
// An unavailable quote must not be interpreted as a zero-priced consultation.
export function priceChanged(
  booking: Pick<BookingForChange, "price" | "duration_min" | "party_size">,
  base: unknown,
) {
  if (typeof base !== "number" || !(base > 0) || typeof booking.price !== "number") return false;
  const units = Math.max(1, Math.floor((booking.duration_min ?? 30) / 30));
  return base * units * Math.max(1, booking.party_size ?? 1) !== booking.price;
}

export function immediateSchedule(date: string, time: string) {
  return { booking_date: date, booking_time: time };
}

export function rescheduleFields(status: BookingForChange["status"], date: string, time: string) {
  if (status === "confirmed")
    return {
      pending_reschedule_date: date,
      pending_reschedule_time: time,
      reschedule_requested_at: new Date().toISOString(),
      reschedule_status: "pending" as const,
    };
  return immediateSchedule(date, time);
}
