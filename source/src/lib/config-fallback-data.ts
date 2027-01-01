import { supabase } from "@/integrations/supabase/client";
import type {
  AlertStatus,
  AlertStatusHistoryRow,
  ConfigFallbackAlertRow,
} from "@/lib/config-fallback-alerts";

export function listFallbackAlerts() {
  return supabase
    .from("config_fallback_alerts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300)
    .abortSignal(AbortSignal.timeout(20_000));
}

export function listRecentStatusHistory() {
  return supabase
    .from("config_fallback_alert_status_history")
    .select("*")
    .order("changed_at", { ascending: false })
    .limit(1000);
}

export async function getHandlerNames(
  rows: ConfigFallbackAlertRow[],
  history: AlertStatusHistoryRow[],
) {
  const ids = Array.from(
    new Set(
      [...history.map((h) => h.changed_by), ...rows.map((r) => r.updated_by)].filter(
        Boolean,
      ) as string[],
    ),
  );

  if (ids.length === 0) return {};
  const { data: profs } = await supabase
    .from("profiles")
    .select("user_id, display_name, nickname")
    .in("user_id", ids);
  const names: Record<string, string> = {};
  for (const p of profs ?? []) {
    names[p.user_id] = p.display_name || p.nickname || p.user_id.slice(0, 8);
  }
  return names;
}

export function watchFallbackAlerts(
  scheduleReload: () => void,
  onStatus: (status: string) => void,
) {
  const channel = supabase
    .channel("admin-config-fallback-alerts")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "config_fallback_alerts" },
      scheduleReload,
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "config_fallback_alert_status_history",
      },
      scheduleReload,
    )
    .subscribe(onStatus);

  return () => {
    void supabase.removeChannel(channel);
  };
}

export function createManualAlert() {
  const correlationId = `manual_${Date.now().toString(36)}`;
  return supabase.from("config_fallback_alerts").insert({
    correlation_id: correlationId,
    scope: "cleanup_alert_email_config",
    env_key: "CLEANUP_ALERT_LOG_LEVEL",
    raw_value: "",
    reason: "관리자가 수동으로 추가한 운영 알림",
    fallback_value: "debug",
    detail: { source: "admin_manual", correlationId },
    channels_sent: [],
    notify_errors: [],
    status: "open",
  });
}

export function deleteFallbackAlert(id: string) {
  return supabase.from("config_fallback_alerts").delete().eq("id", id);
}

export function updateAlertStatus(id: string, next: AlertStatus, note: string | null) {
  return supabase
    .from("config_fallback_alerts")
    .update({ status: next, status_note: note })
    .eq("id", id);
}

export function listAlertHistory(alertId: string) {
  return supabase
    .from("config_fallback_alert_status_history")
    .select("*")
    .eq("alert_id", alertId)
    .order("changed_at", { ascending: false });
}
