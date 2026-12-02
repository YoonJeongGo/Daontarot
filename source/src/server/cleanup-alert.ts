import type { CleanupAlertEmailInput, CleanupAlertEmailResult } from "@/lib/cleanup-alert.types";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  consoleCleanupAlertLogger,
  createLogEmitter,
  type CleanupAlertLogger,
} from "./cleanup-alert-log";

export type CleanupAlertDeps = {
  /** Resend API key. 없으면 발송 불가로 처리합니다. */
  apiKey?: string | undefined;
  from: string;
  renderEmail: (data: CleanupAlertEmailInput) => { subject: string; html: string };
  sendEmail: (payload: {
    from: string;
    to: string[];
    subject: string;
    html: string;
    apiKey: string;
    idempotencyKey?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  /** 구조화 로그 수집기. 기본값은 JSON 한 줄 console 출력. */
  logger?: CleanupAlertLogger;
  /** 동시 호출 구분용 ID (테스트/추적). */
  attemptId?: string;
};
export type CleanupAlertClient = Pick<SupabaseClient<Database>, "from" | "rpc">;

async function databaseResult<T>(operation: () => PromiseLike<T>) {
  try {
    return await operation();
  } catch {
    return undefined;
  }
}

function safeSendError(error: string | undefined) {
  return error && /^(email_timeout|email_network_error|email_http_[45][0-9]{2})$/.test(error)
    ? error
    : "email_send_failed";
}

function newAttemptId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `att-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 실행 ID(logId) 기준 원자적 선점 모델.
 * claim_cleanup_alert_email RPC가 true를 반환한 호출만 실제 발송을 수행합니다.
 * 선점/발송 각 단계는 구조화 로그로 기록되어 CI 실패 시 원인 추적이 가능합니다.
 */
export async function runCleanupAlertEmail(
  supabase: CleanupAlertClient,
  userId: string,
  data: CleanupAlertEmailInput,
  deps: CleanupAlertDeps,
): Promise<CleanupAlertEmailResult> {
  const attemptId = deps.attemptId ?? newAttemptId();
  const log = createLogEmitter(data.logId, attemptId, deps.logger ?? consoleCleanupAlertLogger);

  const { data: isAdmin, error: roleError } = (await databaseResult(() =>
    supabase.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    }),
  )) ?? { data: null, error: true };
  if (roleError || !isAdmin) {
    log("skipped", { reason: "forbidden" });
    throw new Error("Forbidden");
  }
  log("authorized", {});

  const { data: settingRow, error: settingError } = (await databaseResult(() =>
    supabase
      .from("app_settings")
      .select("value")
      .eq("key", "payment_webhook_cleanup_alert")
      .maybeSingle(),
  )) ?? { data: null, error: true };

  if (settingError) {
    log("send_error", { error: "settings_read_failed", stage: "settings" });
    return { ok: false, sent: 0, error: "settings_read_failed" };
  }
  const rawSetting = settingRow?.value;
  const setting: Record<string, Json | undefined> =
    rawSetting && typeof rawSetting === "object" && !Array.isArray(rawSetting) ? rawSetting : {};

  const recipients = (Array.isArray(setting.recipients) ? setting.recipients : []).filter(
    (r): r is string => typeof r === "string" && r.includes("@"),
  );
  log("settings_loaded", {
    emailEnabled: setting.email_enabled === true,
    recipientCount: recipients.length,
    alreadyEmailed: setting.last_emailed_log_id === data.logId,
  });

  if (setting.email_enabled !== true) {
    log("skipped", { reason: "disabled" });
    return { ok: true, sent: 0, skipped: "disabled" };
  }
  if (recipients.length === 0) {
    log("skipped", { reason: "no_recipients" });
    return { ok: true, sent: 0, skipped: "no_recipients" };
  }
  if (setting.last_emailed_log_id === data.logId) {
    log("skipped", { reason: "already_sent", stage: "pre_claim" });
    return { ok: true, sent: 0, skipped: "already_sent" };
  }

  log("claim_attempt", { recipientCount: recipients.length });
  const { data: claimed, error: claimError } = (await databaseResult(() =>
    supabase.rpc("claim_cleanup_alert_email", { _log_id: data.logId, _recipients: recipients }),
  )) ?? { data: null, error: true };
  if (claimError) {
    log("claim_error", { error: "claim_failed" });
    return { ok: false, sent: 0, error: "claim_failed" };
  }
  if (!claimed) {
    log("claim_rejected", { reason: "already_claimed" });
    return { ok: true, sent: 0, skipped: "already_sent" };
  }
  log("claim_acquired", {});

  const finish = async (ok: boolean, error?: string) => {
    try {
      const result = await supabase.rpc("finish_cleanup_alert_email", {
        _log_id: data.logId,
        _ok: ok,
        ...(error ? { _error: error } : {}),
      });
      if (result.error) throw result.error;
      log("finish_recorded", { ok, error: error ?? null });
      return true;
    } catch {
      log("send_error", { stage: "finish", error: "finish_record_failed" });
      return false;
    }
  };

  if (!deps.apiKey) {
    log("send_error", { reason: "no_email_provider" });
    if (!(await finish(false, "no_email_provider")))
      return { ok: false, sent: 0, error: "finish_record_failed" };
    return { ok: false, sent: 0, skipped: "no_email_provider" };
  }

  let res: { ok: boolean; error?: string };
  try {
    const { subject, html } = deps.renderEmail(data);
    log("send_start", { recipientCount: recipients.length });
    res = await deps.sendEmail({
      from: deps.from,
      to: recipients,
      subject,
      html,
      apiKey: deps.apiKey,
      idempotencyKey: `cleanup-alert/${data.logId}`,
    });
  } catch {
    res = { ok: false, error: "email_send_failed" };
  }

  if (!res.ok) {
    const error = safeSendError(res.error);
    log("send_error", { error });
    if (!(await finish(false, error))) return { ok: false, sent: 0, error: "finish_record_failed" };
    return { ok: false, sent: 0, error };
  }
  log("send_ok", { recipientCount: recipients.length });

  if (!(await finish(true)))
    return { ok: false, sent: recipients.length, error: "finish_record_failed" };

  const { error: recordError } = (await databaseResult(() =>
    supabase.from("app_settings").upsert(
      {
        key: "payment_webhook_cleanup_alert",
        value: { ...setting, last_emailed_log_id: data.logId },
      },
      { onConflict: "key" },
    ),
  )) ?? { error: true };
  if (recordError) {
    log("send_error", { stage: "settings", error: "settings_record_failed" });
    return { ok: false, sent: recipients.length, error: "settings_record_failed" };
  }

  log("completed", { sent: recipients.length });
  return { ok: true, sent: recipients.length };
}
