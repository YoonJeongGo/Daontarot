import { z } from "zod";

/** 정리 경고 이메일 파이프라인의 구조화 로그 이벤트. */
export const CLEANUP_ALERT_LOG_EVENTS = [
  "authorized",
  "settings_loaded",
  "skipped",
  "claim_attempt",
  "claim_acquired",
  "claim_rejected",
  "claim_error",
  "send_start",
  "send_ok",
  "send_error",
  "finish_recorded",
  "completed",
] as const;

export type CleanupAlertLogEvent = (typeof CLEANUP_ALERT_LOG_EVENTS)[number];

/** 모든 구조화 로그가 반드시 만족해야 하는 런타임 스키마. */
export const cleanupAlertLogRecordSchema = z
  .object({
    scope: z.literal("cleanup_alert_email"),
    event: z.enum(CLEANUP_ALERT_LOG_EVENTS),
    logId: z.string().min(1),
    attemptId: z.string().min(1),
    at: z.string().refine((v) => !Number.isNaN(Date.parse(v)), {
      message: "at은 ISO-8601 문자열이어야 합니다",
    }),
    elapsedMs: z.number().finite().nonnegative(),
  })
  .catchall(z.unknown());

export type CleanupAlertLogRecord = {
  scope: "cleanup_alert_email";
  event: CleanupAlertLogEvent;
  logId: string;
  attemptId: string;
  at: string;
  elapsedMs: number;
  [key: string]: unknown;
};

export class CleanupAlertLogSchemaError extends Error {
  constructor(
    readonly issues: string[],
    readonly record: unknown,
  ) {
    super(`구조화 로그 스키마 위반: ${issues.join("; ")}`);
    this.name = "CleanupAlertLogSchemaError";
  }
}

export type CleanupAlertLogValidation =
  | { ok: true; record: CleanupAlertLogRecord }
  | { ok: false; issues: string[] };

/** 런타임 검증: 스키마를 만족하면 정규화된 레코드를 반환합니다. */
export function validateCleanupAlertLogRecord(record: unknown): CleanupAlertLogValidation {
  const parsed = cleanupAlertLogRecordSchema.safeParse(record);
  if (parsed.success) {
    return { ok: true, record: parsed.data as CleanupAlertLogRecord };
  }
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
  };
}

/** 잘못된 환경변수 값에 대한 경고 레코드. */
export type CleanupAlertLogConfigWarning = {
  scope: "cleanup_alert_email_config";
  key: string;
  raw: string;
  reason: string;
  fallback: string | number | boolean;
  /** 폴백 발생부터 알림 전송까지 추적하는 상관관계 ID. */
  correlationId?: string;
};

/** 상관관계 ID 생성(폴백 1건 = 1개). */
export function newCorrelationId(prefix = "cfgwarn") {
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${rand}`;
}

export type CleanupAlertLogConfigWarner = (warning: CleanupAlertLogConfigWarning) => void;

const defaultConfigWarner: CleanupAlertLogConfigWarner = (w) => {
  console.warn(JSON.stringify(w));
};

let configWarner: CleanupAlertLogConfigWarner = defaultConfigWarner;
const emittedWarnings = new Set<string>();

/** 경고 싱크 교체(테스트/수집기 연동용). null이면 기본 console.warn 복원. */
export function setLogConfigWarner(warner: CleanupAlertLogConfigWarner | null) {
  configWarner = warner ?? defaultConfigWarner;
}

/** 동일 (키, 값) 경고 중복 억제 상태를 초기화합니다. */
export function resetLogConfigWarnings() {
  emittedWarnings.clear();
}

function warnInvalid(
  key: string,
  raw: string,
  reason: string,
  fallback: string | number | boolean,
  collect?: CleanupAlertLogConfigWarning[],
) {
  const warning: CleanupAlertLogConfigWarning = {
    scope: "cleanup_alert_email_config",
    key,
    raw,
    reason,
    fallback,
    correlationId: newCorrelationId(),
  };
  collect?.push(warning);
  const dedupeKey = `${key}=${raw}|${reason}`;
  if (emittedWarnings.has(dedupeKey)) return;
  emittedWarnings.add(dedupeKey);
  try {
    configWarner(warning);
  } catch {
    // 경고 발행 실패가 로깅 파이프라인을 중단시키지 않도록 무시합니다.
  }
}

/** 엄격 모드 여부. 켜져 있으면 스키마 위반 시 예외를 던집니다. */
export function isStrictLogMode(collect?: CleanupAlertLogConfigWarning[]) {
  const raw = readEnv("CLEANUP_ALERT_LOG_STRICT");
  if (raw === undefined || raw === "") return false;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  warnInvalid("CLEANUP_ALERT_LOG_STRICT", raw, "불리언(1|0|true|false)이 아닙니다", false, collect);
  return false;
}

function readEnv(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

/** 로그 레벨: off < error < warn < info < debug */
export const LOG_LEVELS = ["off", "error", "warn", "info", "debug"] as const;
export type CleanupAlertLogLevel = (typeof LOG_LEVELS)[number];

const LEVEL_RANK: Record<CleanupAlertLogLevel, number> = {
  off: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

/** 각 이벤트의 심각도. 레벨 필터와 샘플링 예외 판단에 사용합니다. */
export const EVENT_LEVELS: Record<CleanupAlertLogEvent, CleanupAlertLogLevel> = {
  authorized: "debug",
  settings_loaded: "debug",
  skipped: "info",
  claim_attempt: "debug",
  claim_acquired: "info",
  claim_rejected: "info",
  claim_error: "error",
  send_start: "debug",
  send_ok: "info",
  send_error: "error",
  finish_recorded: "debug",
  completed: "info",
};

function parseRate(
  key: string,
  raw: string | undefined,
  fallback: number,
  collect?: CleanupAlertLogConfigWarning[],
): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) {
    warnInvalid(key, raw, "0~1 사이의 숫자가 아닙니다", fallback, collect);
    return fallback;
  }
  if (n < 0 || n > 1) {
    const clamped = Math.min(1, Math.max(0, n));
    warnInvalid(key, raw, "0~1 범위를 벗어나 보정했습니다", clamped, collect);
    return clamped;
  }
  return n;
}

function parseLevel(
  raw: string | undefined,
  fallback: CleanupAlertLogLevel,
  collect?: CleanupAlertLogConfigWarning[],
) {
  if (raw === undefined || raw === "") return fallback;
  const v = raw.trim().toLowerCase() as CleanupAlertLogLevel;
  if ((LOG_LEVELS as readonly string[]).includes(v)) return v;
  warnInvalid(
    "CLEANUP_ALERT_LOG_LEVEL",
    raw,
    `허용값(${LOG_LEVELS.join("|")})이 아닙니다`,
    fallback,
    collect,
  );
  return fallback;
}

export type CleanupAlertLogRuntimeConfig = {
  /** 이 레벨보다 낮은 심각도의 이벤트는 기록하지 않습니다. */
  level: CleanupAlertLogLevel;
  /** 0~1. error 이벤트를 제외한 로그의 기록 확률. */
  sampleRate: number;
  /** 0~1. Zod 런타임 검증을 수행할 확률(운영 오버헤드 제어). */
  validateSampleRate: number;
  /** 검증 실패 시 예외를 던질지 여부. */
  strict: boolean;
};

/**
 * 환경변수 기반 런타임 설정.
 * - CLEANUP_ALERT_LOG_LEVEL=off|error|warn|info|debug (기본 debug = 전체 기록)
 * - CLEANUP_ALERT_LOG_SAMPLE_RATE=0~1 (기본 1, error 이벤트는 항상 기록)
 * - CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE=0~1 (기본 1, strict면 1로 승격)
 * - CLEANUP_ALERT_LOG_STRICT=1|true
 */
export function resolveLogConfig(
  overrides: Partial<CleanupAlertLogRuntimeConfig> = {},
  collect?: CleanupAlertLogConfigWarning[],
): CleanupAlertLogRuntimeConfig {
  const strict = overrides.strict ?? isStrictLogMode(collect);
  const level = overrides.level ?? parseLevel(readEnv("CLEANUP_ALERT_LOG_LEVEL"), "debug", collect);
  const sampleRate =
    overrides.sampleRate ??
    parseRate(
      "CLEANUP_ALERT_LOG_SAMPLE_RATE",
      readEnv("CLEANUP_ALERT_LOG_SAMPLE_RATE"),
      1,
      collect,
    );
  const validateSampleRate = strict
    ? 1
    : (overrides.validateSampleRate ??
      parseRate(
        "CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE",
        readEnv("CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE"),
        1,
        collect,
      ));
  return { level, sampleRate, validateSampleRate, strict };
}

/** 설정과 함께 이번 파싱에서 발생한 경고 목록을 반환합니다. */
export function resolveLogConfigWithWarnings(
  overrides: Partial<CleanupAlertLogRuntimeConfig> = {},
): {
  config: CleanupAlertLogRuntimeConfig;
  warnings: CleanupAlertLogConfigWarning[];
} {
  const warnings: CleanupAlertLogConfigWarning[] = [];
  const config = resolveLogConfig(overrides, warnings);
  return { config, warnings };
}

/** 레벨 필터 통과 여부. */
export function shouldLogEvent(event: CleanupAlertLogEvent, level: CleanupAlertLogLevel) {
  return LEVEL_RANK[EVENT_LEVELS[event]] <= LEVEL_RANK[level];
}

/**
 * 런타임 즉시 반영(핫 리로드) 캐시.
 * 매 로그마다 환경변수를 읽되, TTL(기본 1000ms) 동안은 스냅샷을 재사용해
 * 오버헤드를 최소화합니다. TTL=0이면 항상 즉시 재계산합니다.
 * - CLEANUP_ALERT_LOG_CONFIG_TTL_MS=0~n (기본 1000)
 */
const CONFIG_ENV_KEYS = [
  "CLEANUP_ALERT_LOG_LEVEL",
  "CLEANUP_ALERT_LOG_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_STRICT",
] as const;

let cachedConfig: CleanupAlertLogRuntimeConfig | null = null;
let cachedEnvKey = "";
let cachedAt = 0;

function envSnapshotKey() {
  return CONFIG_ENV_KEYS.map((k) => `${k}=${readEnv(k) ?? ""}`).join("|");
}

function configTtlMs() {
  const raw = readEnv("CLEANUP_ALERT_LOG_CONFIG_TTL_MS");
  if (raw === undefined || raw === "") return 1000;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) {
    warnInvalid("CLEANUP_ALERT_LOG_CONFIG_TTL_MS", raw, "0 이상의 숫자가 아닙니다", 1000);
    return 1000;
  }
  return n;
}

/** 캐시를 즉시 비웁니다(설정 변경을 강제로 반영할 때 사용). */
export function invalidateLogConfigCache() {
  cachedConfig = null;
  cachedEnvKey = "";
  cachedAt = 0;
}

/**
 * 현재 시점의 유효 설정. 앱 재시작 없이 환경변수 변경이 반영됩니다.
 * overrides가 있으면 캐시를 우회합니다(명시적 설정이 항상 우선).
 */
export function getLiveLogConfig(
  overrides: Partial<CleanupAlertLogRuntimeConfig> = {},
): CleanupAlertLogRuntimeConfig {
  if (Object.keys(overrides).length > 0) return resolveLogConfig(overrides);

  const key = envSnapshotKey();
  const ttl = configTtlMs();
  const now = Date.now();
  if (cachedConfig && cachedEnvKey === key && (ttl > 0 ? now - cachedAt < ttl : false)) {
    return cachedConfig;
  }
  cachedConfig = resolveLogConfig();
  cachedEnvKey = key;
  cachedAt = now;
  return cachedConfig;
}

export type CleanupAlertLogger = (record: CleanupAlertLogRecord) => void;

/** 기본 로거: 한 줄 JSON으로 stdout에 기록해 CI 로그에서 grep 가능하게 합니다. */
export const consoleCleanupAlertLogger: CleanupAlertLogger = (record) => {
  console.log(JSON.stringify(record));
};

export type CreateLogEmitterOptions = Partial<CleanupAlertLogRuntimeConfig> & {
  /** 샘플링 결정을 위한 난수 소스(테스트 주입용). */
  random?: () => number;
};

export function createLogEmitter(
  logId: string,
  attemptId: string,
  logger: CleanupAlertLogger,
  options: CreateLogEmitterOptions = {},
) {
  const startedAt = Date.now();
  const { random = Math.random, ...configOverrides } = options;

  return (event: CleanupAlertLogEvent, fields: Record<string, unknown> = {}) => {
    // 매 호출마다 유효 설정을 조회해 재시작 없이 변경이 반영되게 합니다.
    const config = getLiveLogConfig(configOverrides);
    // 1) 레벨 필터
    if (!shouldLogEvent(event, config.level)) return;

    // 2) 샘플링 (error 이벤트는 항상 기록)
    const isError = EVENT_LEVELS[event] === "error";
    if (!isError && config.sampleRate < 1) {
      if (config.sampleRate <= 0 || random() >= config.sampleRate) return;
    }

    // 필수 필드는 항상 마지막에 배치해 추가 필드가 덮어쓰지 못하게 합니다.
    const candidate: CleanupAlertLogRecord = {
      ...fields,
      scope: "cleanup_alert_email",
      event,
      logId,
      attemptId,
      at: new Date().toISOString(),
      elapsedMs: Math.max(0, Date.now() - startedAt),
    };

    // 3) 검증 샘플링: 미검증 경로는 조립된 레코드를 그대로 기록합니다.
    const validate =
      config.validateSampleRate >= 1 ||
      (config.validateSampleRate > 0 && random() < config.validateSampleRate);
    if (!validate) {
      logger(candidate);
      return;
    }

    const result = validateCleanupAlertLogRecord(candidate);
    if (result.ok) {
      logger(result.record);
      return;
    }

    if (config.strict) throw new CleanupAlertLogSchemaError(result.issues, candidate);

    // 비엄격 모드: 검증 실패 사실을 담은 안전한 레코드로 대체 기록합니다.
    logger({
      scope: "cleanup_alert_email",
      event: "skipped",
      logId: String(logId || "unknown"),
      attemptId: String(attemptId || "unknown"),
      at: new Date().toISOString(),
      elapsedMs: Math.max(0, Date.now() - startedAt),
      schemaValid: false,
      schemaIssues: result.issues,
      originalEvent: String(event),
    });
  };
}
