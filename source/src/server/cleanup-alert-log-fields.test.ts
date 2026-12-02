import { describe, it, expect } from "vitest";
import {
  runCleanupAlertEmail,
  type CleanupAlertDeps,
  type CleanupAlertClient,
} from "./cleanup-alert";
import type { CleanupAlertEmailInput } from "@/lib/cleanup-alert.types";
import type { CleanupAlertLogRecord } from "./cleanup-alert-log";

const INPUT: CleanupAlertEmailInput = {
  logId: "log-fields-1",
  durationMs: 9000,
  thresholdMs: 5000,
  source: "cron",
  deletedProcessed: 12,
  deletedFailed: 3,
  processedCutoff: "2026-08-01T00:00:00.000Z",
  failedCutoff: "2026-07-01T00:00:00.000Z",
  occurredAt: "2026-08-13T00:00:00.000Z",
};

type Setting = {
  email_enabled?: boolean;
  recipients?: string[];
  last_emailed_log_id?: string;
};

function makeSupabase(
  opts: {
    setting?: Setting;
    isAdmin?: boolean;
    claim?: boolean;
    claimError?: string;
  } = {},
) {
  const setting: Setting = opts.setting ?? {
    email_enabled: true,
    recipients: ["a@example.com"],
  };
  return {
    rpc: async (name: string) => {
      if (name === "has_role") return { data: opts.isAdmin !== false, error: null };
      if (name === "claim_cleanup_alert_email") {
        if (opts.claimError) return { data: null, error: { message: opts.claimError } };
        return { data: opts.claim !== false, error: null };
      }
      return { data: null, error: null };
    },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { value: setting }, error: null }) }),
      }),
      upsert: async () => ({ data: null, error: null }),
    }),
  } as unknown as CleanupAlertClient;
}

function makeDeps(
  logs: CleanupAlertLogRecord[],
  over: Partial<CleanupAlertDeps> = {},
): CleanupAlertDeps {
  return {
    apiKey: "test-key",
    from: "alerts@example.com",
    logger: (r) => logs.push(r),
    renderEmail: () => ({ subject: "s", html: "<p>h</p>" }),
    sendEmail: async () => ({ ok: true }),
    ...over,
  };
}

/** 모든 로그 레코드가 필수 추적 필드를 갖췄는지 확인. */
function assertTraceFields(logs: CleanupAlertLogRecord[], logId: string) {
  expect(logs.length).toBeGreaterThan(0);
  const attemptIds = new Set<string>();
  for (const r of logs) {
    expect(r.scope).toBe("cleanup_alert_email");
    expect(r.logId).toBe(logId);
    expect(typeof r.attemptId).toBe("string");
    expect(r.attemptId.length).toBeGreaterThan(0);
    expect(typeof r.event).toBe("string");
    expect(typeof r.at).toBe("string");
    expect(Number.isFinite(r.elapsedMs)).toBe(true);
    attemptIds.add(r.attemptId);
  }
  expect(attemptIds.size).toBe(1);
  return [...attemptIds][0]!;
}

describe("정리 경고 이메일 — 로그 추적 필드(logId/attemptId)", () => {
  it("정상 발송 경로의 모든 로그에 logId와 동일한 attemptId가 포함된다", async () => {
    const logs: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(makeSupabase(), "admin-1", INPUT, makeDeps(logs));
    const attemptId = assertTraceFields(logs, INPUT.logId);
    expect(logs.map((r) => r.event)).toEqual([
      "authorized",
      "settings_loaded",
      "claim_attempt",
      "claim_acquired",
      "send_start",
      "send_ok",
      "finish_recorded",
      "completed",
    ]);
    expect(attemptId).toBeTruthy();
  });

  it("명시적 attemptId를 주면 모든 로그가 그 값을 사용한다", async () => {
    const logs: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase(),
      "admin-1",
      INPUT,
      makeDeps(logs, { attemptId: "fixed-attempt" }),
    );
    expect(assertTraceFields(logs, INPUT.logId)).toBe("fixed-attempt");
  });

  it("권한 없음 / 비활성 / 수신자 없음 / 이미 발송됨 경로에도 필드가 유지된다", async () => {
    const forbidden: CleanupAlertLogRecord[] = [];
    await expect(
      runCleanupAlertEmail(makeSupabase({ isAdmin: false }), "u", INPUT, makeDeps(forbidden)),
    ).rejects.toThrow("Forbidden");
    assertTraceFields(forbidden, INPUT.logId);

    const disabled: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase({ setting: { email_enabled: false } }),
      "admin-1",
      INPUT,
      makeDeps(disabled),
    );
    assertTraceFields(disabled, INPUT.logId);

    const noRecipients: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase({ setting: { email_enabled: true, recipients: [] } }),
      "admin-1",
      INPUT,
      makeDeps(noRecipients),
    );
    assertTraceFields(noRecipients, INPUT.logId);

    const already: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase({
        setting: {
          email_enabled: true,
          recipients: ["a@example.com"],
          last_emailed_log_id: INPUT.logId,
        },
      }),
      "admin-1",
      INPUT,
      makeDeps(already),
    );
    assertTraceFields(already, INPUT.logId);
  });

  it("선점 거절 / 선점 오류 / 발송 실패 / 키 없음 경로에도 필드가 유지된다", async () => {
    const rejected: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase({ claim: false }),
      "admin-1",
      INPUT,
      makeDeps(rejected),
    );
    assertTraceFields(rejected, INPUT.logId);
    expect(rejected.some((r) => r.event === "claim_rejected")).toBe(true);

    const claimErr: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase({ claimError: "db down" }),
      "admin-1",
      INPUT,
      makeDeps(claimErr),
    );
    assertTraceFields(claimErr, INPUT.logId);
    expect(claimErr.some((r) => r.event === "claim_error")).toBe(true);

    const sendFail: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase(),
      "admin-1",
      INPUT,
      makeDeps(sendFail, { sendEmail: async () => ({ ok: false, error: "500 boom" }) }),
    );
    assertTraceFields(sendFail, INPUT.logId);
    expect(sendFail.some((r) => r.event === "send_error")).toBe(true);

    const noKey: CleanupAlertLogRecord[] = [];
    await runCleanupAlertEmail(
      makeSupabase(),
      "admin-1",
      INPUT,
      makeDeps(noKey, { apiKey: undefined }),
    );
    assertTraceFields(noKey, INPUT.logId);
  });

  it("동시 실행 시 호출마다 attemptId가 서로 달라 로그가 섞이지 않는다", async () => {
    const logs: CleanupAlertLogRecord[] = [];
    await Promise.all(
      ["log-a", "log-b", "log-c"].map((logId) =>
        runCleanupAlertEmail(makeSupabase(), "admin-1", { ...INPUT, logId }, makeDeps(logs)),
      ),
    );
    const byLog = new Map<string, Set<string>>();
    for (const r of logs) {
      expect(typeof r.attemptId).toBe("string");
      if (!byLog.has(r.logId)) byLog.set(r.logId, new Set());
      byLog.get(r.logId)!.add(r.attemptId);
    }
    expect([...byLog.keys()].sort()).toEqual(["log-a", "log-b", "log-c"]);
    const all = new Set<string>();
    for (const s of byLog.values()) {
      expect(s.size).toBe(1);
      all.add([...s][0]!);
    }
    expect(all.size).toBe(3);
  });
});
