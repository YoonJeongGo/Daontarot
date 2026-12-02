import { describe, it, expect } from "vitest";
import {
  createLogEmitter,
  validateCleanupAlertLogRecord,
  type CleanupAlertLogRecord,
} from "./cleanup-alert-log";

/**
 * Zod 런타임 검증의 오버헤드 예산.
 * 환경변수로 조정 가능(느린 CI 러너 대비).
 */
const BUDGET_US_PER_RECORD = Number(process.env["CLEANUP_ALERT_LOG_PERF_BUDGET_US"] ?? 60);
const MAX_OVERHEAD_RATIO = Number(process.env["CLEANUP_ALERT_LOG_PERF_MAX_RATIO"] ?? 25);
const N = Number(process.env["CLEANUP_ALERT_LOG_PERF_N"] ?? 20_000);

function bench(label: string, iterations: number, fn: (i: number) => void) {
  // 워밍업(JIT 안정화)
  for (let i = 0; i < Math.min(2000, iterations); i++) fn(i);
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn(i);
  const totalMs = performance.now() - start;
  const usPer = (totalMs * 1000) / iterations;

  console.log(
    JSON.stringify({
      scope: "cleanup_alert_log_perf",
      label,
      iterations,
      totalMs: Number(totalMs.toFixed(2)),
      usPerRecord: Number(usPer.toFixed(3)),
    }),
  );
  return usPer;
}

describe("구조화 로그 Zod 검증 성능 예산", () => {
  it(`검증 자체가 레코드당 ${BUDGET_US_PER_RECORD}µs 미만이다`, () => {
    const record: CleanupAlertLogRecord = {
      scope: "cleanup_alert_email",
      event: "claim_attempt",
      logId: "log-1",
      attemptId: "att-1",
      at: new Date().toISOString(),
      elapsedMs: 12,
      recipientCount: 3,
    };

    const usPer = bench("validate_only", N, () => {
      const r = validateCleanupAlertLogRecord(record);
      if (!r.ok) throw new Error("unexpected invalid record");
    });

    expect(usPer).toBeLessThan(BUDGET_US_PER_RECORD);
  });

  it(`emitter 전체 경로가 검증 없는 기준선 대비 ${MAX_OVERHEAD_RATIO}배 미만이다`, () => {
    const sink: CleanupAlertLogRecord[] = [];
    const push = (r: CleanupAlertLogRecord) => {
      sink.length = 0;
      sink.push(r);
    };

    // 기준선: 검증 없이 동일한 레코드 조립 + 로깅
    const startedAt = Date.now();
    const baseline = bench("emit_without_validation", N, (i) => {
      push({
        recipientCount: i,
        scope: "cleanup_alert_email",
        event: "claim_attempt",
        logId: "log-1",
        attemptId: "att-1",
        at: new Date().toISOString(),
        elapsedMs: Math.max(0, Date.now() - startedAt),
      });
    });

    const log = createLogEmitter("log-1", "att-1", push);
    const withValidation = bench("emit_with_validation", N, (i) => {
      log("claim_attempt", { recipientCount: i });
    });

    const ratio = withValidation / Math.max(baseline, 0.0001);

    console.log(
      JSON.stringify({
        scope: "cleanup_alert_log_perf",
        label: "overhead_ratio",
        ratio: Number(ratio.toFixed(2)),
        budgetRatio: MAX_OVERHEAD_RATIO,
      }),
    );

    expect(sink).toHaveLength(1);
    expect(ratio).toBeLessThan(MAX_OVERHEAD_RATIO);
    expect(withValidation).toBeLessThan(BUDGET_US_PER_RECORD * 2);
  });

  it("실패 경로(비엄격 대체 기록)도 예산 안에서 동작한다", () => {
    const sink: CleanupAlertLogRecord[] = [];
    const log = createLogEmitter(
      "",
      "att-1",
      (r) => {
        sink.length = 0;
        sink.push(r);
      },
      { strict: false },
    );

    const usPer = bench("emit_invalid_fallback", Math.floor(N / 2), () => {
      log("send_ok");
    });

    expect(sink[0]!["schemaValid"]).toBe(false);
    expect(usPer).toBeLessThan(BUDGET_US_PER_RECORD * 3);
  });
});
