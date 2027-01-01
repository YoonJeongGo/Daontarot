import { supabase } from "@/integrations/supabase/client";
import { cancelAdministrativeBooking, decideReschedule } from "@/lib/booking-admin";

export type AdminBooking = {
  id: string;
  user_id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  price: number;
  status: string;
  depositor_name: string | null;
  paid_at: string | null;
  payment_route: string;
  payment_environment: string;
  is_instant: boolean;
  deposit_reported_at?: string | null;
  deposit_note: string | null;
  pending_reschedule_date: string | null;
  pending_reschedule_time: string | null;
  reschedule_requested_at: string | null;
  reschedule_status: "pending" | "approved" | "rejected" | null;
  tarotists: { name: string; title: string; user_id: string | null } | null;
  profiles: { display_name: string | null } | null;
};

export async function listAdminBookings(signal: AbortSignal): Promise<AdminBooking[] | null> {
  const { data } = await supabase
    .from("bookings")
    .select(
      "id, user_id, booking_date, booking_time, party_size, duration_min, price, status, depositor_name, paid_at, payment_route, payment_environment, is_instant, deposit_reported_at, deposit_note, pending_reschedule_date, pending_reschedule_time, reschedule_requested_at, reschedule_status, tarotists ( name, title, user_id )",
    )
    .filter("payment_environment", "eq", "live")
    .order("created_at", { ascending: false });

  // 다른 계정으로 전환했다면 이전 계정의 고객 프로필 조회도 시작하지 않는다.
  if (signal.aborted || !data) return null;
  if (!data.length) return [];
  // 프로필 닉네임 별도 조회
  const userIds = Array.from(new Set(data.map((b) => b.user_id)));
  const { data: profs } = await supabase
    .from("profiles")
    .select("user_id, display_name")
    .in("user_id", userIds);
  if (signal.aborted) return null;
  const map = new Map((profs ?? []).map((p) => [p.user_id, p.display_name]));
  return data.map((b) => ({
    ...b,
    profiles: { display_name: map.get(b.user_id) ?? null },
  })) as AdminBooking[];
}

export function cancelAdminBooking(userId: string, bookingId: string) {
  return cancelAdministrativeBooking(supabase, userId, bookingId);
}

export function decideAdminReschedule(bookingId: string, approve: boolean) {
  return decideReschedule(supabase, bookingId, approve);
}
