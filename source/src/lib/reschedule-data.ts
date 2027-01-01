import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "./booking-contracts";
import type { BookingForChange } from "./account-bookings";
import { immediateSchedule, priceChanged, rescheduleFields } from "./customer-reschedule";

export async function checkReschedulePrice(booking: BookingForChange) {
  try {
    const { data } = await supabase
      .from("tarotists")
      .select("price_30min")
      .eq("id", booking.tarotist_id)
      .maybeSingle();
    return priceChanged(booking, data?.price_30min);
  } catch {
    // A failed quote lookup is non-blocking under the existing policy.
    return false;
  }
}

export function saveReschedule(booking: BookingForChange, date: string, time: string) {
  return supabase
    .from("bookings")
    .update(rescheduleFields(booking.status, date, time))
    .eq("id", booking.id);
}

export function withdrawReschedule(bookingId: string) {
  return supabase
    .from("bookings")
    .update({
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_requested_at: null,
      reschedule_status: null,
    })
    .eq("id", bookingId);
}

// Checkout requires an owner-filtered write and confirmation of the saved schedule.
export function saveCheckoutSchedule(
  bookingId: string,
  userId: string,
  date: string,
  time: string,
) {
  return supabase
    .from("bookings")
    .update(immediateSchedule(date, time))
    .eq("id", bookingId)
    .eq("user_id", userId)
    .select("id,booking_date,booking_time")
    .maybeSingle()
    .then(
      (result) => result,
      () => ({ data: null, error: { message: "연결 실패" } }),
    );
}

export function loadOccupiedStarts(tarotistId: string, dateStr: string, duration: number) {
  return bookingClient(supabase)
    .rpc("get_occupied_booking_starts", {
      _tarotist_id: tarotistId,
      _booking_date: dateStr,
      _duration_min: duration,
    })
    .then(
      (result) => result,
      () => ({ data: null, error: { message: "연결 실패" } }),
    );
}
