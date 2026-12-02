import type { CleanupAlertLogConfigWarning } from "./cleanup-alert-log";
import {
  setLogConfigWarner,
  resolveLogConfigWithWarnings,
  LOG_LEVELS,
  newCorrelationId,
} from "./cleanup-alert-log";

/**
 * 잘못된 환경변수로 폴백이 발생하면 운영자에게 알림을 보냅니다.
 * - CLEANUP_ALERT_CONFIG_NOTIFY=1|0 (기본: 채널이 하나라도 설정되면 on)
 * - CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL=https://... (Slack 호환 JSON)
 * - CLEANUP_ALERT_CONFIG_NOTIFY_EMAILS=support@example.org,support@example.org (Resend 발송)
 * - CLEANUP_ALERT_CONFIG_NOTIFY_FROM="Ops <support@example.org>"
 * - CLEANUP_ALERT_CONFIG_NOTIFY_COOLDOWN_MS=300000 (동일 경고 재알림 최소 간격)
 */

export type ConfigNotifyDeps = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  onError?: (info: { channel: string; error: string }) => void;
  /** 저장 훅(기본: Cloud DB의 config_fallback_alerts). false면 저장하지 않습니다. */
  persist?:
    | false
    | ((
        warning: CleanupAlertLogConfigWarning,
        result: ConfigNotifyResult,
      ) => Promise<unknown> | unknown);
};

export type ConfigNotifyResult = {
  sent: string[];
  skipped: "disabled" | "cooldown" | "no_channel" | null;
  errors: { channel: string; error: string }[];
  correlationId: string;
  /** 대시보드 저장 성공 여부(저장 비활성화 시 null). */
  persisted?: boolean | null;
};

const lastSentAt = new Map<string, number>();

class NotificationFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function safeNotificationError(error: string) {
  return /^(email|webhook)_(network_error|timeout|unavailable|http_[45][0-9]{2})$/.test(error)
    ? error
    : "notification_send_failed";
}

async function fetchNotification(
  doFetch: typeof fetch | undefined,
  channel: "webhook" | "email",
  url: string,
  init: RequestInit,
) {
  if (!doFetch) throw new NotificationFailure(`${channel}_unavailable`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await doFetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new NotificationFailure(`${channel}_http_${response.status}`);
  } catch (error) {
    if (controller.signal.aborted) throw new NotificationFailure(`${channel}_timeout`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function env(name: string) {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

function truthy(raw: string | undefined) {
  if (raw === undefined || raw.trim() === "") return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return undefined;
}

function cooldownMs() {
  const n = Number((env("CLEANUP_ALERT_CONFIG_NOTIFY_COOLDOWN_MS") ?? "").trim());
  return Number.isFinite(n) && n >= 0 ? n : 300_000;
}

function recipients() {
  return (env("CLEANUP_ALERT_CONFIG_NOTIFY_EMAILS") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function warningDedupeKey(w: CleanupAlertLogConfigWarning) {
  return `${w.key}|${w.raw}|${w.reason}`;
}

/** 알림 중복 억제 상태 초기화(테스트/운영 리셋용). */
export function resetConfigNotifyState() {
  lastSentAt.clear();
}

/** 알림에 첨부할 로그 설정 환경변수 목록(비밀값 없음). */
const CONFIG_ENV_KEYS = [
  "CLEANUP_ALERT_LOG_LEVEL",
  "CLEANUP_ALERT_LOG_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_STRICT",
  "CLEANUP_ALERT_LOG_CONFIG_TTL_MS",
] as const;

const EXPECTED: Record<string, string> = {
  CLEANUP_ALERT_LOG_LEVEL: LOG_LEVELS.join("|"),
  CLEANUP_ALERT_LOG_SAMPLE_RATE: "0~1 사이의 숫자",
  CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE: "0~1 사이의 숫자",
  CLEANUP_ALERT_LOG_STRICT: "1|0|true|false",
  CLEANUP_ALERT_LOG_CONFIG_TTL_MS: "0 이상의 숫자(ms)",
};

export type ConfigWarningDetail = {
  scope: "cleanup_alert_email_config";
  correlationId: string;
  detectedAt: string;
  invalid: {
    key: string;
    raw: string;
    rawType: string;
    expected: string;
    reason: string;
    fallback: string | number | boolean;
    fallbackType: string;
  };
  env: Record<string, { raw: string | null; valid: boolean }>;
  effectiveConfig: Record<string, unknown>;
  validationErrors: {
    key: string;
    raw: string;
    reason: string;
    fallback: string | number | boolean;
  }[];
};

/** 폴백된 환경값과 검증 에러 원인을 담은 상세 JSON을 만듭니다. */
export function buildConfigWarningDetail(
  warning: CleanupAlertLogConfigWarning,
  correlationId = warning.correlationId ?? newCorrelationId(),
): ConfigWarningDetail {
  let config: Record<string, unknown> = {};
  let warnings: CleanupAlertLogConfigWarning[] = [];
  try {
    const resolved = resolveLogConfigWithWarnings();
    config = { ...resolved.config };
    warnings = resolved.warnings;
  } catch {
    // 설정 해석 실패가 알림 자체를 막지 않도록 무시합니다.
  }
  const invalidKeys = new Set(warnings.map((w) => w.key).concat(warning.key));

  const envSnapshot: ConfigWarningDetail["env"] = {};
  for (const k of CONFIG_ENV_KEYS) {
    const raw = env(k);
    envSnapshot[k] = { raw: raw ?? null, valid: !invalidKeys.has(k) };
  }

  const all = warnings.some((w) => warningDedupeKey(w) === warningDedupeKey(warning))
    ? warnings
    : [warning, ...warnings];

  return {
    scope: "cleanup_alert_email_config",
    correlationId,
    detectedAt: new Date().toISOString(),
    invalid: {
      key: warning.key,
      raw: warning.raw,
      rawType: typeof warning.raw,
      expected: EXPECTED[warning.key] ?? "docs/ops/cleanup-alert-log-env.md 참고",
      reason: warning.reason,
      fallback: warning.fallback,
      fallbackType: typeof warning.fallback,
    },
    env: envSnapshot,
    effectiveConfig: config,
    validationErrors: all.map((w) => ({
      key: w.key,
      raw: w.raw,
      reason: w.reason,
      fallback: w.fallback,
    })),
  };
}

export function formatConfigWarning(
  w: CleanupAlertLogConfigWarning,
  correlationId = w.correlationId ?? newCorrelationId(),
) {
  const detail = buildConfigWarningDetail(w, correlationId);
  return {
    title: `[로그 설정 경고] ${w.key} 값이 잘못되어 폴백이 적용되었습니다`,
    body:
      `상관관계 ID: ${correlationId}\n` +
      `환경변수: ${w.key}\n` +
      `입력값: ${JSON.stringify(w.raw)}\n` +
      `사유: ${w.reason}\n` +
      `적용된 폴백: ${String(w.fallback)}\n` +
      `허용값: ${detail.invalid.expected}\n` +
      `발생 시각: ${detail.detectedAt}\n\n` +
      `상세 JSON:\n${JSON.stringify(detail, null, 2)}`,
    detail,
  };
}

/** 경고 1건을 설정된 채널로 전송합니다. 실패해도 예외를 던지지 않습니다. */
export async function notifyConfigWarning(
  warning: CleanupAlertLogConfigWarning,
  deps: ConfigNotifyDeps = {},
): Promise<ConfigNotifyResult> {
  const doFetch = deps.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
  const now = deps.now ?? Date.now;
  const correlationId = warning.correlationId ?? newCorrelationId();
  const result: ConfigNotifyResult = {
    sent: [],
    skipped: null,
    errors: [],
    correlationId,
  };
  const trace = (event: string, fields: Record<string, unknown> = {}) => {
    console.log(
      JSON.stringify({
        scope: "cleanup_alert_email_config_notify",
        event,
        correlationId,
        key: warning.key,
        at: new Date().toISOString(),
        ...fields,
      }),
    );
  };

  const finalize = async (r: ConfigNotifyResult) => {
    if (deps.persist === false) {
      r.persisted = null;
      return r;
    }
    try {
      if (deps.persist) {
        await deps.persist(warning, r);
        r.persisted = true;
      } else {
        const { persistConfigFallbackAlert } = await import("./cleanup-alert-log-store");
        const saved = await persistConfigFallbackAlert(warning, r);
        r.persisted = saved.ok;
        if (!saved.ok) trace("persist_error", { error: "config_alert_store_failed" });
      }
    } catch {
      r.persisted = false;
      trace("persist_error", { error: "config_alert_store_failed" });
    }
    return r;
  };

  const recordError = (channel: "webhook" | "email", exception: unknown) => {
    const error =
      exception instanceof NotificationFailure
        ? safeNotificationError(exception.code)
        : `${channel}_network_error`;
    result.errors.push({ channel, error });
    trace("send_error", { channel, error });
    try {
      deps.onError?.({ channel, error });
    } catch {
      trace("callback_error", { channel, error: "notification_callback_failed" });
    }
  };

  const webhookUrl = (env("CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL") ?? "").trim();
  const emails = recipients();
  const apiKey = (env("RESEND_API_KEY") ?? "").trim();
  const hasChannel = Boolean(webhookUrl) || (emails.length > 0 && Boolean(apiKey));

  const explicit = truthy(env("CLEANUP_ALERT_CONFIG_NOTIFY"));
  if (explicit === false) {
    result.skipped = "disabled";
    trace("skipped", { reason: "disabled" });
    return finalize(result);
  }
  if (!hasChannel) {
    result.skipped = "no_channel";
    trace("skipped", { reason: "no_channel" });
    return finalize(result);
  }

  const dedupeKey = warningDedupeKey(warning);
  const last = lastSentAt.get(dedupeKey);
  const cooldown = cooldownMs();
  if (last !== undefined && now() - last < cooldown) {
    result.skipped = "cooldown";
    trace("skipped", { reason: "cooldown" });
    return finalize(result);
  }
  lastSentAt.set(dedupeKey, now());

  const { title, body, detail } = formatConfigWarning(warning, correlationId);
  trace("notify_start", {
    channels: [webhookUrl ? "webhook" : null, emails.length && apiKey ? "email" : null].filter(
      Boolean,
    ),
  });

  if (webhookUrl) {
    try {
      await fetchNotification(doFetch, "webhook", webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: `${title}\n${body}`,
          correlationId,
          scope: warning.scope,
          key: warning.key,
          raw: warning.raw,
          reason: warning.reason,
          fallback: warning.fallback,
          detail,
        }),
      });
      result.sent.push("webhook");
      trace("send_ok", { channel: "webhook" });
    } catch (e) {
      recordError("webhook", e);
    }
  }

  if (emails.length > 0 && apiKey) {
    try {
      await fetchNotification(doFetch, "email", "https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          from:
            (env("CLEANUP_ALERT_CONFIG_NOTIFY_FROM") ?? "").trim() ||
            "Ops Alerts <support@example.org>",
          to: emails,
          subject: title,
          text: body,
        }),
      });
      result.sent.push("email");
      trace("send_ok", { channel: "email" });
    } catch (e) {
      recordError("email", e);
    }
  }

  // 전 채널 실패 시 다음 경고에서 재시도할 수 있게 쿨다운을 해제합니다.
  if (result.sent.length === 0) lastSentAt.delete(dedupeKey);
  trace("notify_finished", { sent: result.sent, errors: result.errors.length });

  return finalize(result);
}

/**
 * 설정 경고 싱크에 알림 연동을 설치합니다.
 * 기존 동작(구조화 JSON 경고 로그)은 유지하고 알림을 비동기로 덧붙입니다.
 */
export function installConfigWarningNotifier(deps: ConfigNotifyDeps = {}) {
  setLogConfigWarner((w) => {
    const correlationId = w.correlationId ?? newCorrelationId();
    const withId = { ...w, correlationId };
    console.warn(JSON.stringify(withId));
    void notifyConfigWarning(withId, deps).catch(() => {});
  });
}

/** 알림 연동 해제(기본 console.warn 싱크로 복원). */
export function uninstallConfigWarningNotifier() {
  setLogConfigWarner(null);
  resetConfigNotifyState();
}
