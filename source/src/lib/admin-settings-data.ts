import { supabase } from "@/integrations/supabase/client";

export type BookingStatus = "pending_payment" | "confirmed" | "cancelled" | "completed";
export const ALL_BOOKING_STATUSES: BookingStatus[] = [
  "pending_payment",
  "confirmed",
  "completed",
  "cancelled",
];

export async function loadPreviewStatuses() {
  const { data } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", "booking_blocking_statuses")
    .maybeSingle();

  const statuses = data?.value;
  if (!Array.isArray(statuses)) return [];
  return statuses.filter((value): value is BookingStatus =>
    ALL_BOOKING_STATUSES.some((status) => status === value),
  );
}

export async function savePreviewStatuses(blockingStatuses: BookingStatus[]) {
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key: "booking_blocking_statuses", value: blockingStatuses }, { onConflict: "key" });
  return error;
}

export async function loadTimezoneNoticeDefault(userId: string) {
  const { data } = await supabase
    .from("user_preferences")
    .select("admin_timezone_notice_default_open")
    .eq("user_id", userId)
    .maybeSingle();
  return data?.admin_timezone_notice_default_open ?? null;
}

export async function saveTimezoneNoticeDefault(userId: string, value: boolean) {
  const { error } = await supabase
    .from("user_preferences")
    .upsert(
      { user_id: userId, admin_timezone_notice_default_open: value },
      { onConflict: "user_id" },
    );
  return error;
}

export async function postAdminTestNotification(userId: string) {
  const { error } = await supabase.from("notifications").insert({
    user_id: userId,
    title: "테스트 알림",
    body: `관리자 화면에서 발송된 테스트 알림입니다. (${new Date().toLocaleString("ko-KR")})`,
    type: "test",
  });
  if (error) throw error;
}
