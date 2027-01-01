import { supabase } from "@/integrations/supabase/client";

export type MyBooking = {
  is_instant?: boolean;
  id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  price: number;
  status: string;
  payment_route?: string;
  confirmation_basis?: string;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  paid_at: string | null;
  tarotist_id: string;
  payment_status: string;
  refund_amount: number | null;
  refunded_at: string | null;
};

export const myBookingFields =
  "id, is_instant, booking_date, booking_time, party_size, duration_min, price, status, paid_at, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, tarotist_id, payment_status, refund_amount, refunded_at" as const;

export function loadMyBookings(userId: string) {
  return supabase
    .from("bookings")
    .select(myBookingFields)
    .filter("payment_environment", "eq", "live")
    .eq("user_id", userId)
    .order("booking_date", { ascending: false })
    .limit(50);
}

export const inquiryBookingFields =
  "id,user_id,tarotist_id,booking_date,booking_time,price,paid_at,status,payment_route,confirmation_basis,deposit_reported_at,deposit_flagged_at,payment_status,refund_amount,is_instant,payment_environment" as const;

export async function loadInquiryBookings(
  actorId: string,
  counselorId: string,
  bookingIds: readonly string[],
) {
  // Keep the URL of each PostgREST lookup bounded for long-running conversations.
  const batches = [];
  for (let offset = 0; offset < bookingIds.length; offset += 50) {
    const { data, error } = await supabase
      .from("bookings")
      .select(inquiryBookingFields)
      .eq("user_id", actorId)
      .eq("tarotist_id", counselorId)
      .in("id", bookingIds.slice(offset, offset + 50));
    if (error || !data) throw new Error("연결된 예약을 불러오지 못했어요.");
    batches.push(...data);
  }
  return new Map(
    batches
      .filter((row) => row.user_id === actorId && row.tarotist_id === counselorId)
      .map((row) => [row.id, row]),
  );
}

export function readCancelledBooking(bookingId: string, refetchSelect?: string) {
  return supabase
    .from("bookings")
    .select(
      refetchSelect ??
        "id, is_instant, booking_date, booking_time, price, status, depositor_name, memo, paid_at, payment_status, deposit_reported_at, deposit_flagged_at, payment_environment, tarotist_id, refund_amount, refund_policy_applied, cancelled_at, tarotists ( name, title )",
    )
    .eq("id", bookingId)
    .maybeSingle();
}
