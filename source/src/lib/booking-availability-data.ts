import { supabase } from "@/integrations/supabase/client";

export function loadActiveAvailability(tarotistId: string) {
  return supabase
    .from("tarotist_availability")
    .select("day_of_week, start_time, end_time, slot_duration_min")
    .eq("tarotist_id", tarotistId)
    .eq("is_active", true);
}

export function loadBookedSlots(
  tarotistId: string,
  date: string,
  from: string | null,
  to: string | null,
) {
  // Explicit nulls select the four-argument overload even for a full day.
  const params = {
    _tarotist_id: tarotistId,
    _booking_date: date,
    _time_from: from ? `${from}:00` : null,
    _time_to: to ? `${to}:00` : null,
  };
  return supabase.rpc("get_booked_slots", params);
}

const blockingKey = "booking_blocking_statuses";
export const blockingSettingsChange = {
  event: "*",
  schema: "public",
  table: "app_settings",
  filter: `key=eq.${blockingKey}`,
} as const;

export function loadBlockingSettings() {
  return supabase
    .from("app_settings")
    .select("value, updated_at")
    .eq("key", blockingKey)
    .maybeSingle();
}

export function watchBlockingSettings(onChange: () => void) {
  const channel = supabase
    .channel("consult-app-settings-blocking")
    .on("postgres_changes", blockingSettingsChange, onChange)
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}
