import { supabase } from "@/integrations/supabase/client";

import type { Tables } from "@/integrations/supabase/types";

export type PaymentSettings = Pick<
  Tables<"payment_settings">,
  "bank_name" | "account_number" | "account_holder" | "toss_link" | "instructions"
>;

export type BookingSummary = {
  is_instant?: boolean;
  payment_due_at?: string | null;
  id: string;
  price: number;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  payment_status?: string;
  refund_amount?: number | null;
  payment_route?: string;
  confirmation_basis?: string;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  status: string;
  depositor_name: string | null;
  deposit_note?: string | null;
  paid_at: string | null;
};

export type CheckoutBooking = BookingSummary & {
  payment_environment?: "live" | "simulation" | "provider_test";
  deposit_note: string | null;
  tarotist_id: string | null;
  refund_policy_applied?: string | null;
  cancelled_at?: string | null;
  tarotists: { name: string; title: string } | null;
};

export const checkoutCancelFields =
  "id, is_instant, payment_due_at, booking_date, booking_time, price, duration_min, party_size, status, depositor_name, deposit_note, paid_at, payment_status, deposit_reported_at, deposit_flagged_at, tarotist_id, refund_amount, refund_policy_applied, cancelled_at, payment_route, confirmation_basis, tarotists ( name, title )";

// The full checkout also supports the existing payment sandbox.
export async function loadCheckout(bookingId: string, userId: string) {
  const [booking, settings] = await Promise.all([
    supabase
      .from("bookings")
      .select(`${checkoutCancelFields}, payment_environment`)
      .eq("id", bookingId)
      .eq("user_id", userId)
      .maybeSingle(),
    supabase
      .from("payment_settings")
      .select("bank_name, account_number, account_holder, toss_link, instructions")
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  return {
    booking: booking.data as unknown as CheckoutBooking | null,
    settings: settings.data,
  };
}

// Transfer instructions are restricted to the current user's live bookings.
export async function readLivePayment(bookingId: string, userId: string): Promise<BookingSummary> {
  const { data: b, error: bErr } = await supabase
    .from("bookings")
    .select(
      "id, is_instant, payment_due_at, price, booking_date, booking_time, party_size, duration_min, payment_status, status, depositor_name, deposit_note, paid_at, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, refund_amount",
    )
    .eq("id", bookingId)
    .eq("user_id", userId)
    .filter("payment_environment", "eq", "live")
    .maybeSingle();
  if (bErr) throw new Error(`예약 조회 실패: ${bErr.message}`);
  if (!b) throw new Error("예약을 찾을 수 없어요"); // RLS로 본인 예약만 조회됨

  return b as BookingSummary;
}

export function readTransferSettings() {
  return supabase
    .from("payment_settings")
    .select("bank_name, account_number, account_holder, instructions, toss_link")
    .eq("is_active", true)
    .maybeSingle();
}

export function readDepositorName(userId: string) {
  return supabase.from("profiles").select("display_name").eq("user_id", userId).maybeSingle();
}

export function readCheckoutProfile(userId: string) {
  return supabase
    .from("profiles")
    .select("display_name, phone")
    .eq("user_id", userId)
    .maybeSingle();
}

export function readDepositStatus(bookingId: string, userId: string) {
  return supabase
    .from("bookings")
    .select(
      "id,status,paid_at,payment_status,payment_route,confirmation_basis,deposit_reported_at,deposit_flagged_at,refund_amount",
    )
    .eq("id", bookingId)
    .eq("user_id", userId)
    .maybeSingle();
}

export function subscribeToBooking(
  channel: "booking" | "deposit-report",
  bookingId: string,
  onChange: (next: Partial<CheckoutBooking> | null) => void,
) {
  let subscribed = true;
  const connection = supabase
    .channel(`${channel}-${bookingId}`)
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "bookings", filter: `id=eq.${bookingId}` },
      (payload) => {
        if (subscribed) onChange(payload?.new as Partial<CheckoutBooking> | null);
      },
    )
    .subscribe();
  return () => {
    subscribed = false;
    void supabase.removeChannel(connection);
  };
}
