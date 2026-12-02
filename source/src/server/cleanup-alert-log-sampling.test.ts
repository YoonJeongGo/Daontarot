import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createLogEmitter,
  resolveLogConfig,
  shouldLogEvent,
  type CleanupAlertLogRecord,
} from "./cleanup-alert-log";

const ENV_KEYS = [
  "CLEANUP_ALERT_LOG_LEVEL",
  "CLEANUP_ALERT_LOG_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_STRICT",
];

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function collector() {
  const logs: CleanupAlertLogRecord[] = [];
  return { logs, sink: (r: CleanupAlertLogRecord) => logs.push(r) };
}

describe("운영용 로그 레벨/샘플링 환경변수", () => {
  it("기본값은 debug 레벨(전체 기록), 샘플링/검증 100%", () => {
    expect(resolveLogConfig()).toEqual({
      level: "debug",
      sampleRate: 1,
      validateSampleRate: 1,
      strict: false,
    });
  });

  it("환경변수를 파싱하고 잘못된 값은 기본값으로 폴백한다", () => {
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "DEBUG";
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "0.25";
    process.env["CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE"] = "5";
    expect(resolveLogConfig()).toMatchObject({
      level: "debug",
      sampleRate: 0.25,
      validateSampleRate: 1,
    });

    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "nope";
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "abc";
    expect(resolveLogConfig()).toMatchObject({ level: "debug", sampleRate: 1 });
  });

  it("strict 모드는 검증 샘플링을 항상 100%로 승격한다", () => {
    process.env["CLEANUP_ALERT_LOG_STRICT"] = "1";
    process.env["CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE"] = "0";
    expect(resolveLogConfig()).toMatchObject({ strict: true, validateSampleRate: 1 });
  });

  it("레벨 필터: info에서는 debug 이벤트가 제외된다", () => {
    expect(shouldLogEvent("claim_attempt", "info")).toBe(false);
    expect(shouldLogEvent("send_ok", "info")).toBe(true);
    expect(shouldLogEvent("send_error", "error")).toBe(true);
    expect(shouldLogEvent("send_ok", "error")).toBe(false);

    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "info";
    const { logs, sink } = collector();
    const log = createLogEmitter("log-1", "att-1", sink);
    log("claim_attempt");
    log("send_ok");
    expect(logs.map((l) => l.event)).toEqual(["send_ok"]);
  });

  it("level=off면 아무것도 기록하지 않는다", () => {
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "off";
    const { logs, sink } = collector();
    const log = createLogEmitter("log-1", "att-1", sink);
    log("send_error");
    log("send_ok");
    expect(logs).toHaveLength(0);
  });

  it("샘플링은 확률로 로그를 줄이지만 error 이벤트는 항상 남긴다", () => {
    const { logs, sink } = collector();
    let i = 0;
    const random = () => [0.05, 0.9][i++ % 2]!;
    const log = createLogEmitter("log-1", "att-1", sink, {
      level: "debug",
      sampleRate: 0.1,
      random,
    });
    log("send_ok"); // 0.05 < 0.1 → 기록
    log("send_ok"); // 0.9 → 제외
    log("send_error"); // error → 항상 기록
    expect(logs.map((l) => l.event)).toEqual(["send_ok", "send_error"]);
  });

  it("sampleRate=0이면 난수 없이 비-에러 로그를 모두 버린다", () => {
    const { logs, sink } = collector();
    const log = createLogEmitter("log-1", "att-1", sink, {
      level: "debug",
      sampleRate: 0,
      random: () => {
        throw new Error("난수를 호출하면 안 됩니다");
      },
    });
    log("send_ok");
    log("claim_error");
    expect(logs.map((l) => l.event)).toEqual(["claim_error"]);
  });

  it("검증 샘플링이 0이면 Zod 검증을 건너뛰고 그대로 기록한다", () => {
    const { logs, sink } = collector();
    const log = createLogEmitter("", "att-1", sink, {
      validateSampleRate: 0,
      strict: false,
    });
    log("send_ok");
    // 검증을 건너뛰었으므로 대체 레코드가 아닌 원본이 기록된다
    expect(logs[0]).toMatchObject({ event: "send_ok", logId: "" });
    expect(logs[0]!["schemaValid"]).toBeUndefined();
  });

  it("검증 샘플링이 켜진 경우 스키마 위반은 여전히 대체 기록된다", () => {
    const { logs, sink } = collector();
    const log = createLogEmitter("", "att-1", sink, {
      validateSampleRate: 1,
      strict: false,
    });
    log("send_ok");
    expect(logs[0]!["schemaValid"]).toBe(false);
    expect(logs[0]!["originalEvent"]).toBe("send_ok");
  });
});
