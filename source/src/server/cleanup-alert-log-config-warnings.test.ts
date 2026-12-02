import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resolveLogConfigWithWarnings,
  setLogConfigWarner,
  resetLogConfigWarnings,
  invalidateLogConfigCache,
  getLiveLogConfig,
  type CleanupAlertLogConfigWarning,
} from "./cleanup-alert-log";

const KEYS = [
  "CLEANUP_ALERT_LOG_LEVEL",
  "CLEANUP_ALERT_LOG_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE",
  "CLEANUP_ALERT_LOG_STRICT",
  "CLEANUP_ALERT_LOG_CONFIG_TTL_MS",
];
let saved: Record<string, string | undefined> = {};
let emitted: CleanupAlertLogConfigWarning[] = [];

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  emitted = [];
  resetLogConfigWarnings();
  setLogConfigWarner((w) => emitted.push(w));
  invalidateLogConfigCache();
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  setLogConfigWarner(null);
  resetLogConfigWarnings();
  invalidateLogConfigCache();
});

describe("환경변수 런타임 검증과 안전한 폴백", () => {
  it("정상 값에서는 경고가 없다", () => {
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "info";
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "0.5";
    const { config, warnings } = resolveLogConfigWithWarnings();
    expect(config).toMatchObject({ level: "info", sampleRate: 0.5 });
    expect(warnings).toHaveLength(0);
    expect(emitted).toHaveLength(0);
  });

  it("잘못된 레벨은 debug로 폴백하고 경고를 발행한다", () => {
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "verbose";
    const { config, warnings } = resolveLogConfigWithWarnings();
    expect(config.level).toBe("debug");
    expect(warnings[0]).toMatchObject({
      key: "CLEANUP_ALERT_LOG_LEVEL",
      raw: "verbose",
      fallback: "debug",
    });
    expect(emitted).toHaveLength(1);
  });

  it("숫자가 아닌 샘플링 값은 기본값 1로 폴백하고 경고한다", () => {
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "abc";
    const { config, warnings } = resolveLogConfigWithWarnings();
    expect(config.sampleRate).toBe(1);
    expect(warnings[0]!.key).toBe("CLEANUP_ALERT_LOG_SAMPLE_RATE");
  });

  it("범위를 벗어난 값은 보정하고 보정값을 경고에 담는다", () => {
    process.env["CLEANUP_ALERT_LOG_VALIDATE_SAMPLE_RATE"] = "5";
    process.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"] = "-2";
    const { config, warnings } = resolveLogConfigWithWarnings();
    expect(config).toMatchObject({ validateSampleRate: 1, sampleRate: 0 });
    expect(warnings.map((w) => w.fallback).sort()).toEqual([0, 1]);
  });

  it("불리언이 아닌 strict 값은 false로 폴백하고 경고한다", () => {
    process.env["CLEANUP_ALERT_LOG_STRICT"] = "yes";
    const { config, warnings } = resolveLogConfigWithWarnings();
    expect(config.strict).toBe(false);
    expect(warnings[0]!.key).toBe("CLEANUP_ALERT_LOG_STRICT");
    // 0/false는 정상값이므로 경고 없음
    process.env["CLEANUP_ALERT_LOG_STRICT"] = "false";
    expect(resolveLogConfigWithWarnings().warnings).toHaveLength(0);
  });

  it("잘못된 TTL은 1000ms로 폴백하고 경고한다", () => {
    process.env["CLEANUP_ALERT_LOG_CONFIG_TTL_MS"] = "-5";
    getLiveLogConfig();
    expect(emitted.some((w) => w.key === "CLEANUP_ALERT_LOG_CONFIG_TTL_MS")).toBe(true);
  });

  it("동일한 잘못된 값은 반복 호출해도 한 번만 경고한다", () => {
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "nope";
    resolveLogConfigWithWarnings();
    resolveLogConfigWithWarnings();
    resolveLogConfigWithWarnings();
    expect(emitted).toHaveLength(1);
  });

  it("경고 싱크가 던져도 설정 해석은 계속된다", () => {
    setLogConfigWarner(() => {
      throw new Error("sink down");
    });
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "bad";
    expect(resolveLogConfigWithWarnings().config.level).toBe("debug");
  });
});
