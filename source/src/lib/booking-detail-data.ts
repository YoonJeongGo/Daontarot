import type { PaymentHistoryItem } from "./payment-history";
import { supabase } from "@/integrations/supabase/client";

export type BookingDetail = {
  is_instant?: boolean;
  id: string;
  user_id: string;
  booking_date: string;
  booking_time: string;
  duration_min: number;
  party_size: number;
  price: number;
  status: string;
  memo: string | null;
  paid_at: string | null;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  depositor_name: string | null;
  payment_method: string;
  payment_status: string;
  payment_route?: string | null;
  payment_environment: PaymentHistoryItem["payment_environment"];
  confirmation_basis: PaymentHistoryItem["confirmation_basis"];
  payment_method_detail: string | null;
  payment_receipt_url: string | null;
  refund_amount: number | null;
  refunded_at: string | null;
  payment_due_at: string | null;
  created_at: string;
  tarotist_id: string;
  contact_phone: string | null;
};

// RLS controls whether the caller is allowed to see this booking and its contacts.
export async function loadBookingDetail(bookingId: string) {
  const { data: rawData, error: err } = await supabase
    .from("bookings")
    .select(
      "id, is_instant, user_id, booking_date, booking_time, duration_min, party_size, price, status, memo, paid_at, deposit_reported_at, deposit_flagged_at, depositor_name, payment_method, payment_status, payment_environment, payment_route, confirmation_basis, payment_method_detail, payment_receipt_url, refund_amount, refunded_at, payment_due_at, created_at, tarotist_id, contact_phone",
    )
    .eq("id", bookingId)
    .maybeSingle();
  // The generated schema predates these existing payment-evidence columns.
  const data = rawData as unknown as BookingDetail | null;
  return { data, error: err };
}
export function loadBookingContacts(data: Pick<BookingDetail, "tarotist_id" | "user_id">) {
  return Promise.all([
    supabase.from("tarotists").select("name").eq("id", data.tarotist_id).maybeSingle(),
    supabase
      .from("profiles")
      .select("display_name, nickname, phone")
      .eq("user_id", data.user_id)
      .maybeSingle(),
  ]);
}
