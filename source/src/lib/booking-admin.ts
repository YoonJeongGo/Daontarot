import { bookingClient, dataRow } from "./booking-contracts";
import { runCancelBooking } from "@/lib/cancel-booking-core";

// Browser calls carry its signed-in Supabase token; these RPCs also authorize in
// PostgreSQL. The returned row is authoritative, never a fabricated optimistic state.
export async function decideReschedule(supabase: unknown, bookingId: string, approve: boolean) {
  const { data, error } = await bookingClient(supabase).rpc("decide_booking_reschedule", {
    _booking_id: bookingId,
    _approve: approve,
  });
  if (error) throw new Error(error.message);
  const row = dataRow(Array.isArray(data) ? data[0] : data);
  if (!row || row.id !== bookingId || row.reschedule_status !== (approve ? "approved" : "rejected"))
    throw new Error("변경 처리 결과를 확인하지 못했어요");
  return row;
}
export async function cancelAdministrativeBooking(
  supabase: unknown,
  userId: string,
  bookingId: string,
) {
  return runCancelBooking({ supabase, userId }, { bookingId });
}
