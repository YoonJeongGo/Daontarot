import { supabase } from "@/integrations/supabase/client";
import {
  queryBookingAttempt,
  retryBookingAttempt,
  submitBookingAttempt,
  type BookingAttempt,
} from "@/lib/booking-create";

export type Tarotist = {
  id: string;
  slug: string;
  name: string;
  title: string;
  specialty: string;
  years: number;
  price_30min: number;
  booking_offer?: unknown;
};

export function loadConsultProfile(userId: string) {
  return supabase.from("profiles").select("display_name").eq("user_id", userId).maybeSingle();
}

export async function loadConsultTarotists() {
  const { data, error } = await supabase
    .from("tarotists")
    .select("id, slug, name, title, specialty, years, price_30min, booking_offer")
    .eq("is_active", true)
    .order("name", { ascending: true })
    .order("id", { ascending: true });

  return { data: (data ?? []) as unknown as Tarotist[], error };
}

export function submitConsultBooking(attempt: BookingAttempt, actorId: string) {
  return submitBookingAttempt(supabase, attempt, actorId);
}

export function checkConsultBooking(
  attempt: BookingAttempt,
  actorId: string | undefined,
  retry: boolean,
) {
  return (retry ? retryBookingAttempt : queryBookingAttempt)(supabase, attempt, actorId);
}
