import { runCancelBooking } from "@/lib/cancel-booking-core";
import { supabase } from "@/integrations/supabase/client";

type CommonBooking = {
  is_instant?: boolean;
  id: string;
  booking_date: string;
  booking_time: string;
  status: "pending_payment" | "confirmed" | "completed" | "cancelled";
  payment_route?: string;
  confirmation_basis?: string;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  paid_at: string | null;
  pending_reschedule_date: string | null;
  pending_reschedule_time: string | null;
  reschedule_status: "pending" | "approved" | "rejected" | null;
  tarotists: { name: string; title: string } | null;
};

export type BookingForChange = CommonBooking & {
  user_id: string;
  tarotist_id: string;
  payment_method?: string | null;
  depositor_name?: string | null;
  price?: number | null;
  party_size?: number | null;
  duration_min?: number | null;
};

export type AccountBooking = CommonBooking & {
  tarotist_id?: string;
  payment_environment?: "live" | "simulation" | "provider_test";
  party_size: number;
  duration_min: number;
  price: number;
  payment_status?: string;
  refund_amount?: number | null;
  refund_policy_applied?: string | null;
  cancelled_at?: string | null;
};

const accountFields =
  "id, tarotist_id, is_instant, booking_date, booking_time, party_size, duration_min, status, price, paid_at, payment_status, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, pending_reschedule_date, pending_reschedule_time, reschedule_status, refund_amount, refund_policy_applied, cancelled_at, payment_environment, tarotists ( name, title )";

export async function listAccountBookings(userId: string) {
  const { data, error } = await supabase
    .from("bookings")
    .select(accountFields)
    .eq("user_id", userId)
    .order("booking_date", { ascending: false })
    .order("booking_time", { ascending: false });
  if (error) throw error;
  return (data ?? []) as AccountBooking[];
}

export async function loadBookingForChange(bookingId: string) {
  const { data, error } = await supabase
    .from("bookings")
    .select(
      "id, is_instant, user_id, tarotist_id, booking_date, booking_time, status, paid_at, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, payment_method, depositor_name, price, party_size, duration_min, pending_reschedule_date, pending_reschedule_time, reschedule_status, tarotists ( name, title )",
    )
    .eq("id", bookingId)
    .maybeSingle();
  return { data: data as BookingForChange | null, error };
}

export function cancelAccountBooking(userId: string, bookingId: string) {
  return runCancelBooking({ supabase, userId }, { bookingId });
}

type BookingEvent =
  | { kind: "remove"; id: string }
  | { kind: "upsert"; row: AccountBooking }
  | { kind: "counselor"; id: string; tarotists: AccountBooking["tarotists"] };

// Realtime rows have no joined counselor. The late join can fill in the label,
// but must not overwrite newer payment/cancellation events or revive a deleted row.
export function applyBookingEvent(rows: AccountBooking[], event: BookingEvent): AccountBooking[] {
  if (event.kind === "remove") return rows.filter((row) => row.id !== event.id);
  if (event.kind === "counselor")
    return rows.map((row) => (row.id === event.id ? { ...row, tarotists: event.tarotists } : row));
  const index = rows.findIndex((row) => row.id === event.row.id);
  if (index === -1) return [event.row, ...rows];
  const copy = rows.slice();
  copy[index] = { ...copy[index], ...event.row };
  return copy;
}

export function subscribeAccountBookings(userId: string, receive: (event: BookingEvent) => void) {
  let closed = false;
  async function loadCounselor(id: string) {
    const { data, error } = await supabase
      .from("bookings")
      .select(accountFields)
      .eq("id", id)
      .maybeSingle();
    if (!closed && !error && data?.id === id)
      receive({ kind: "counselor", id, tarotists: data.tarotists });
  }
  const channel = supabase
    .channel(`mypage-bookings-${userId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "bookings",
        filter: `user_id=eq.${userId}`,
      },
      (payload) => {
        if (closed) return;
        if (payload.eventType === "DELETE") {
          const id = payload.old?.id;
          if (id) receive({ kind: "remove", id });
          return;
        }
        const row = payload.new as AccountBooking;
        if (!row?.id) return;
        receive({ kind: "upsert", row });
        if (payload.eventType === "INSERT")
          void loadCounselor(row.id).catch(() => {
            // Keep the original realtime row when its optional label cannot be loaded.
          });
      },
    )
    .subscribe();
  return () => {
    closed = true;
    void supabase.removeChannel(channel);
  };
}
