import { describe, it, expect } from "vitest";
import {
  createLogEmitter,
  validateCleanupAlertLogRecord,
  CleanupAlertLogSchemaError,
  type CleanupAlertLogRecord,
} from "./cleanup-alert-log";

describe("구조화 로그 런타임 스키마 검증", () => {
  it("정상 레코드는 통과한다", () => {
    const r = validateCleanupAlertLogRecord({
      scope: "cleanup_alert_email",
      event: "send_ok",
      logId: "log-1",
      attemptId: "att-1",
      at: new Date().toISOString(),
      elapsedMs: 5,
      extra: { a: 1 },
    });
    expect(r.ok).toBe(true);
  });

  it("필수 필드 누락/타입 오류를 잡아낸다", () => {
    const r = validateCleanupAlertLogRecord({
      scope: "other",
      event: "nope",
      logId: "",
      attemptId: 1,
      at: "not-a-date",
      elapsedMs: -1,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.length).toBeGreaterThanOrEqual(5);
  });

  it("emitter가 생성한 로그는 항상 스키마를 만족한다", () => {
    const logs: CleanupAlertLogRecord[] = [];
    const log = createLogEmitter("log-1", "att-1", (r) => logs.push(r));
    log("claim_attempt", { recipientCount: 2 });
    log("send_ok", {});
    expect(logs).toHaveLength(2);
    for (const r of logs) {
      expect(validateCleanupAlertLogRecord(r).ok).toBe(true);
    }
  });

  it("추가 필드가 필수 필드를 덮어쓰지 못한다", () => {
    const logs: CleanupAlertLogRecord[] = [];
    const log = createLogEmitter("log-1", "att-1", (r) => logs.push(r));
    log("send_ok", { logId: "", attemptId: 123, scope: "hacked" } as never);
    expect(logs[0]).toMatchObject({
      scope: "cleanup_alert_email",
      logId: "log-1",
      attemptId: "att-1",
      event: "send_ok",
    });
  });

  it("잘못된 식별자는 비엄격 모드에서 대체 레코드로 기록된다", () => {
    const logs: CleanupAlertLogRecord[] = [];
    const log = createLogEmitter("", "att-1", (r) => logs.push(r), { strict: false });
    log("send_ok");
    expect(logs[0]!["schemaValid"]).toBe(false);
    expect(logs[0]!["originalEvent"]).toBe("send_ok");
    expect(validateCleanupAlertLogRecord(logs[0]).ok).toBe(true);
  });

  it("엄격 모드에서는 예외를 던진다", () => {
    const log = createLogEmitter("", "att-1", () => {}, { strict: true });
    expect(() => log("send_ok")).toThrow(CleanupAlertLogSchemaError);
  });
});
