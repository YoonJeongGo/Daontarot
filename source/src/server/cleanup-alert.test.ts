import { describe, it, expect, onTestFailed } from "vitest";
import {
  runCleanupAlertEmail,
  type CleanupAlertDeps,
  type CleanupAlertClient,
} from "./cleanup-alert";
import type { CleanupAlertEmailInput } from "@/lib/cleanup-alert.types";
import type { CleanupAlertLogRecord } from "./cleanup-alert-log";

/** 실패한 CI 테스트에서 원인 추적이 가능하도록 구조화 로그를 덤프합니다. */
function dumpLogsOnFailure(name: string, logs: CleanupAlertLogRecord[]) {
  onTestFailed(() => {
    console.error(
      `\n===== cleanup_alert_email structured logs (${name}) — ${logs.length} records =====`,
    );
    for (const r of logs) {
      console.error(JSON.stringify(r));
    }
    console.error("===== end structured logs =====\n");
  });
}

const INPUT: CleanupAlertEmailInput = {
  logId: "log-1",
  durationMs: 9000,
  thresholdMs: 5000,
  source: "cron",
  deletedProcessed: 12,
  deletedFailed: 3,
  processedCutoff: "2026-08-01T00:00:00.000Z",
  failedCutoff: "2026-07-01T00:00:00.000Z",
  occurredAt: "2026-08-13T00:00:00.000Z",
};

/**
 * claim_cleanup_alert_email의 원자성을 in-memory로 재현:
 * 동일 logId에 대해 "sending" 선점은 단 하나만 성공한다.
 */
function makeFakeSupabase(
  opts: {
    sendDelayMs?: number;
    failStage?: "claim" | "finish" | "settings_read" | "settings_record";
    throwFailure?: boolean;
  } = {},
) {
  const claims = new Map<string, "sending" | "sent" | "failed">();
  const state = {
    setting: {
      email_enabled: true,
      recipients: ["a@example.com", "b@example.com"],
      last_emailed_log_id: undefined as string | undefined,
    },
    rpcCalls: [] as string[],
    finishes: [] as Array<{ logId: string; ok: boolean; error: string | null }>,
    sends: 0,
  };

  const supabase = {
    rpc: async (name: string, args: { _log_id: string; _ok?: boolean; _error?: string | null }) => {
      state.rpcCalls.push(name);
      if (
        (name === "finish_cleanup_alert_email" && opts.failStage === "finish") ||
        (name === "claim_cleanup_alert_email" && opts.failStage === "claim")
      ) {
        if (opts.throwFailure) throw new Error("private@example.invalid SECRET");
        return { data: null, error: { message: "private@example.invalid SECRET" } };
      }
      if (name === "has_role") return { data: true, error: null };
      if (name === "claim_cleanup_alert_email") {
        // 원자적 upsert 시뮬레이션 (동기 구간 = 단일 트랜잭션)
        const cur = claims.get(args._log_id);
        if (cur === "sending" || cur === "sent") return { data: false, error: null };
        claims.set(args._log_id, "sending");
        return { data: true, error: null };
      }
      if (name === "finish_cleanup_alert_email") {
        claims.set(args._log_id, args._ok ? "sent" : "failed");
        state.finishes.push({
          logId: args._log_id,
          ok: args._ok === true,
          error: args._error ?? null,
        });
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
    from: (_table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (opts.failStage === "settings_read") {
              if (opts.throwFailure) throw new Error("private@example.invalid SECRET");
              return { data: null, error: { message: "private@example.invalid SECRET" } };
            }
            return { data: { value: { ...state.setting } }, error: null };
          },
        }),
      }),
      upsert: async (row: { value: { last_emailed_log_id?: string } }) => {
        if (opts.failStage === "settings_record") {
          if (opts.throwFailure) throw new Error("private@example.invalid SECRET");
          return { data: null, error: { message: "private@example.invalid SECRET" } };
        }
        state.setting.last_emailed_log_id = row.value.last_emailed_log_id;
        return { data: null, error: null };
      },
    }),
  };

  const logs: CleanupAlertLogRecord[] = [];

  const deps: CleanupAlertDeps = {
    apiKey: "test-key",
    logger: (r) => logs.push(r),
    from: "alerts@example.com",
    renderEmail: () => ({ subject: "s", html: "<p>h</p>" }),
    sendEmail: async () => {
      if (opts.sendDelayMs) {
        await new Promise((r) => setTimeout(r, opts.sendDelayMs));
      }
      state.sends += 1;
      return { ok: true };
    },
  };

  return { supabase: supabase as unknown as CleanupAlertClient, deps, state, claims, logs };
}

describe("정리 경고 이메일 — 실행 ID 기준 원자적 선점", () => {
  it("does not expose provider messages in response, logs, or finish records", async () => {
    const { supabase, deps, state, logs } = makeFakeSupabase();
    deps.sendEmail = async () => ({
      ok: false,
      error: "private@example.invalid token=SECRET fixture",
    });
    const result = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(result).toMatchObject({ ok: false, error: "email_send_failed" });
    expect(JSON.stringify({ result, logs, finishes: state.finishes })).not.toMatch(
      /private@example|SECRET/,
    );
  });
  it("records a failed claim completion even when the provider throws", async () => {
    const { supabase, deps, state } = makeFakeSupabase();
    deps.sendEmail = async () => {
      throw new Error("private@example.invalid SECRET");
    };
    const result = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(result).toMatchObject({ ok: false, error: "email_send_failed" });
    expect(state.finishes).toEqual([{ logId: "log-1", ok: false, error: "email_send_failed" }]);
  });
  it("does not claim success when recording completion fails after the provider accepted the send", async () => {
    const { supabase, deps, logs } = makeFakeSupabase({ failStage: "finish" });
    const result = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(result).toMatchObject({ ok: false, sent: 2, error: "finish_record_failed" });
    expect(logs.some((row) => row.event === "finish_recorded")).toBe(false);
    expect(JSON.stringify({ result, logs })).not.toContain("SECRET");
  });
  it.each(["claim", "finish", "settings_read", "settings_record"] as const)(
    "redacts thrown DB errors at %s without reporting completion",
    async (failStage) => {
      const { supabase, deps, logs } = makeFakeSupabase({ failStage, throwFailure: true });
      const result = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
      const error = {
        claim: "claim_failed",
        finish: "finish_record_failed",
        settings_read: "settings_read_failed",
        settings_record: "settings_record_failed",
      }[failStage];
      expect(result).toMatchObject({ ok: false, error });
      expect(logs.some((row) => row.event === "completed")).toBe(false);
      expect(JSON.stringify({ result, logs })).not.toContain("SECRET");
    },
  );
  it("동시 10개 요청에서도 정확히 1건만 발송된다", async () => {
    const { supabase, deps, state, logs } = makeFakeSupabase({ sendDelayMs: 20 });
    dumpLogsOnFailure(expect.getState().currentTestName ?? "test", logs);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => runCleanupAlertEmail(supabase, "admin-1", INPUT, deps)),
    );

    expect(state.sends).toBe(1);
    expect(results.filter((r) => r.sent > 0)).toHaveLength(1);
    expect(results.filter((r) => r.skipped === "already_sent")).toHaveLength(9);
    expect(state.finishes).toEqual([{ logId: "log-1", ok: true, error: null }]);

    // 구조화 로그: 선점 성공 1건 / 거절 9건 / 발송 1건
    const events = logs.map((r) => r.event);
    expect(events.filter((e) => e === "claim_attempt")).toHaveLength(10);
    expect(events.filter((e) => e === "claim_acquired")).toHaveLength(1);
    expect(events.filter((e) => e === "claim_rejected")).toHaveLength(9);
    expect(events.filter((e) => e === "send_ok")).toHaveLength(1);
    const acquired = logs.find((r) => r.event === "claim_acquired")!;
    const sent = logs.find((r) => r.event === "send_ok")!;
    expect(sent.attemptId).toBe(acquired.attemptId);
    expect(logs.every((r) => r.scope === "cleanup_alert_email")).toBe(true);
    expect(logs.every((r) => r.logId === "log-1")).toBe(true);
  });

  it("발송 완료 후 같은 logId를 다시 요청해도 재발송하지 않는다", async () => {
    const { supabase, deps, state, logs } = makeFakeSupabase();
    dumpLogsOnFailure(expect.getState().currentTestName ?? "test", logs);

    const first = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(first).toEqual({ ok: true, sent: 2 });

    const second = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(second).toMatchObject({ sent: 0, skipped: "already_sent" });
    expect(state.sends).toBe(1);
  });

  it("다른 logId는 각각 별도로 발송된다", async () => {
    const { supabase, deps, state, logs } = makeFakeSupabase();
    dumpLogsOnFailure(expect.getState().currentTestName ?? "test", logs);

    await Promise.all([
      runCleanupAlertEmail(supabase, "admin-1", INPUT, deps),
      runCleanupAlertEmail(supabase, "admin-1", { ...INPUT, logId: "log-2" }, deps),
    ]);

    expect(state.sends).toBe(2);
    expect(state.finishes.map((f) => f.logId).sort()).toEqual(["log-1", "log-2"]);
  });

  it("발송 실패 시 선점이 해제되어 재시도가 가능하다", async () => {
    const { supabase, deps, state, logs } = makeFakeSupabase();
    dumpLogsOnFailure(expect.getState().currentTestName ?? "test", logs);
    let fail = true;
    deps.sendEmail = async () => {
      if (fail) return { ok: false, error: "500 boom" };
      state.sends += 1;
      return { ok: true };
    };

    const failed = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(failed).toMatchObject({ ok: false, sent: 0, error: "email_send_failed" });

    fail = false;
    const retried = await runCleanupAlertEmail(supabase, "admin-1", INPUT, deps);
    expect(retried).toEqual({ ok: true, sent: 2 });
    expect(state.sends).toBe(1);
  });

  it("선점 실패(동시 경합)한 호출은 finish를 호출하지 않는다", async () => {
    const { supabase, deps, state, logs } = makeFakeSupabase({ sendDelayMs: 10 });
    dumpLogsOnFailure(expect.getState().currentTestName ?? "test", logs);
    await Promise.all([
      runCleanupAlertEmail(supabase, "admin-1", INPUT, deps),
      runCleanupAlertEmail(supabase, "admin-1", INPUT, deps),
      runCleanupAlertEmail(supabase, "admin-1", INPUT, deps),
    ]);
    expect(state.finishes).toHaveLength(1);
  });
});
