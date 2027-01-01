import { supabase } from "@/integrations/supabase/client";
import type { CustomerRecords } from "@/lib/admin-customer-directory";

export async function loadCustomerRecords(): Promise<CustomerRecords> {
  const [bRes, pRes] = await Promise.all([
    supabase
      .from("bookings")
      .select(
        "id, user_id, booking_date, booking_time, party_size, duration_min, price, status, payment_status, depositor_name, contact_phone, payment_due_at, auto_cancelled_at, created_at",
      )
      .filter("payment_environment", "eq", "live")
      .order("booking_date", { ascending: false })
      .limit(500),
    supabase.from("profiles").select("user_id, display_name, nickname, phone").limit(500),
  ]);

  if (bRes.error || pRes.error) throw bRes.error ?? pRes.error;
  return { bookings: bRes.data, profiles: pRes.data };
}

export function subscribeCustomerBookings(onChange: () => void) {
  const channel = supabase
    .channel("admin-customers-bookings")
    .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, onChange)
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

export async function updateBookingContact(bookingId: string, phone: string) {
  const { error } = await supabase
    .from("bookings")
    .update({ contact_phone: phone.trim() })
    .eq("id", bookingId);
  if (error) throw error;
}
