import type { CleanupAlertLogConfigWarning } from "./cleanup-alert-log";
import { buildConfigWarningDetail, safeNotificationError } from "./cleanup-alert-log-notify";
import type { ConfigNotifyResult } from "./cleanup-alert-log-notify";
import type { Json } from "@/integrations/supabase/types";

export type ConfigFallbackAlertRow = {
  id: string;
  correlation_id: string;
  scope: string;
  env_key: string;
  raw_value: string;
  reason: string;
  fallback_value: string;
  detail: unknown;
  channels_sent: string[];
  notify_skipped: string | null;
  notify_errors: unknown;
  created_at: string;
};

export type ConfigFallbackAlertInsert = {
  correlation_id: string;
  scope: string;
  env_key: string;
  raw_value: string;
  reason: string;
  fallback_value: string;
  detail: unknown;
  channels_sent: string[];
  notify_skipped: string | null;
  notify_errors: unknown;
};

/** 폴백 경고 + 알림 결과를 저장용 레코드로 변환합니다. */
export function buildConfigFallbackAlertRecord(
  warning: CleanupAlertLogConfigWarning,
  result: Pick<ConfigNotifyResult, "sent" | "skipped" | "errors" | "correlationId">,
): ConfigFallbackAlertInsert {
  const correlationId = result.correlationId ?? warning.correlationId ?? "unknown";
  return {
    correlation_id: correlationId,
    scope: warning.scope,
    env_key: warning.key,
    raw_value: String(warning.raw ?? ""),
    reason: warning.reason,
    fallback_value: String(warning.fallback),
    detail: buildConfigWarningDetail(warning, correlationId),
    channels_sent: result.sent,
    notify_skipped: result.skipped,
    notify_errors: result.errors.map(({ channel, error }) => ({
      channel: channel === "email" || channel === "webhook" ? channel : "unknown",
      error: safeNotificationError(error),
    })),
  };
}

/** 서비스 롤 클라이언트로 폴백 알림 기록을 저장합니다. 실패해도 예외를 던지지 않습니다. */
export async function persistConfigFallbackAlert(
  warning: CleanupAlertLogConfigWarning,
  result: Pick<ConfigNotifyResult, "sent" | "skipped" | "errors" | "correlationId">,
): Promise<{ ok: boolean; error?: string }> {
  try {
    if (typeof process !== "undefined" && !process.env?.["SUPABASE_SERVICE_ROLE_KEY"]) {
      return { ok: false, error: "config_alert_store_unconfigured" };
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const record = buildConfigFallbackAlertRecord(warning, result);
    const { error } = await supabaseAdmin.from("config_fallback_alerts").insert({
      ...record,
      detail: record.detail as Json,
      notify_errors: record.notify_errors as Json,
    });
    if (error) return { ok: false, error: "config_alert_store_failed" };
    return { ok: true };
  } catch {
    return { ok: false, error: "config_alert_store_failed" };
  }
}
