import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createLogEmitter,
  getLiveLogConfig,
  invalidateLogConfigCache,
  type CleanupAlertLogRecord,
} from "./cleanup-alert-log";

const KEYS = [
  "CLEANUP_ALERT_LOG_LEVEL",
  "CLEANUP_ALERT_LOG_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_STRICT",
  "CLEANUP_ALERT_LOG_CONFIG_TTL_MS",
];
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  invalidateLogConfigCache();
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  invalidateLogConfigCache();
});

function collector() {
  const logs: CleanupAlertLogRecord[] = [];
  return { logs, sink: (r: CleanupAlertLogRecord) => logs.push(r) };
}

describe("환경변수 변경의 런타임 즉시 반영", () => {
  it("이미 생성된 emitter도 레벨 변경을 즉시 반영한다", () => {
    const { logs, sink } = collector();
    const log = createLogEmitter("log-1", "att-1", sink);
    log("claim_attempt"); // debug 기본 → 기록
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "error";
    log("claim_attempt"); // 필터됨
    log("send_error"); // error → 기록
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "debug";
    log("claim_attempt"); // 다시 기록
    expect(logs.map((l) => l.event)).toEqual(["claim_attempt", "send_error", "claim_attempt"]);
  });

  it("샘플링/strict 변경도 재시작 없이 반영된다", () => {
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "1";
    expect(getLiveLogConfig().sampleRate).toBe(1);
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "0";
    expect(getLiveLogConfig().sampleRate).toBe(0);
    process.env["CLEANUP_ALERT_LOG_STRICT"] = "1";
    process.env["CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE"] = "0";
    expect(getLiveLogConfig()).toMatchObject({ strict: true, validateSampleRate: 1 });
  });

  it("TTL 동안 동일 환경에서는 스냅샷을 재사용한다", () => {
    process.env["CLEANUP_ALERT_LOG_CONFIG_TTL_MS"] = "60000";
    const a = getLiveLogConfig();
    const b = getLiveLogConfig();
    expect(b).toBe(a);
    // 값이 바뀌면 TTL과 무관하게 즉시 재계산된다
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "warn";
    expect(getLiveLogConfig().level).toBe("warn");
  });

  it("명시적 옵션 오버라이드는 환경변수 변경보다 우선한다", () => {
    const { logs, sink } = collector();
    const log = createLogEmitter("log-1", "att-1", sink, { level: "debug" });
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "off";
    log("claim_attempt");
    expect(logs).toHaveLength(1);
  });
});
