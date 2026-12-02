import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildConfigFallbackAlertRecord,
  persistConfigFallbackAlert,
} from "./cleanup-alert-log-store";
import { notifyConfigWarning, resetConfigNotifyState } from "./cleanup-alert-log-notify";
import type { CleanupAlertLogConfigWarning } from "./cleanup-alert-log";
import { filterAlerts, type ConfigFallbackAlertRow } from "@/routes/admin.config-fallback-alerts";

const fakeDb = vi.hoisted(() => ({ shouldThrow: false }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      insert: async () => {
        if (fakeDb.shouldThrow) throw new Error("private@example.invalid SECRET");
        return { error: { message: "private@example.invalid SECRET" } };
      },
    }),
  },
}));

const warning: CleanupAlertLogConfigWarning = {
  scope: "cleanup_alert_email_config",
  key: "CLEANUP_ALERT_LOG_LEVEL",
  raw: "verbose",
  reason: "허용값이 아닙니다",
  fallback: "debug",
  correlationId: "cfgwarn_test",
};

beforeEach(() => {
  resetConfigNotifyState();
  process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
});
afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"];
});

describe("폴백 알림 저장", () => {
  it.each([false, true])("redacts persistence failure (throw=%s)", async (shouldThrow) => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-fixture-key");
    fakeDb.shouldThrow = shouldThrow;
    const result = await persistConfigFallbackAlert(warning, {
      sent: [],
      skipped: null,
      errors: [],
      correlationId: "cfgwarn_test",
    });
    expect(result).toEqual({ ok: false, error: "config_alert_store_failed" });
  });
  it("does not persist arbitrary notification error strings", () => {
    const record = buildConfigFallbackAlertRecord(warning, {
      sent: [],
      skipped: null,
      errors: [{ channel: "email", error: "private@example.invalid SECRET" }],
      correlationId: "cfgwarn_test",
    });
    expect(record.notify_errors).toEqual([{ channel: "email", error: "notification_send_failed" }]);
  });
  it("경고와 알림 결과를 저장 레코드로 변환한다", () => {
    const rec = buildConfigFallbackAlertRecord(warning, {
      sent: ["webhook"],
      skipped: null,
      errors: [],
      correlationId: "cfgwarn_test",
    });
    expect(rec.correlation_id).toBe("cfgwarn_test");
    expect(rec.env_key).toBe("CLEANUP_ALERT_LOG_LEVEL");
    expect(rec.raw_value).toBe("verbose");
    expect(rec.fallback_value).toBe("debug");
    expect(rec.channels_sent).toEqual(["webhook"]);
    expect(rec.detail).toMatchObject({ correlationId: "cfgwarn_test" });
  });

  it("알림 전송 후 저장 훅이 동일 상관관계 ID로 호출된다", async () => {
    const persist = vi.fn();
    const res = await notifyConfigWarning(warning, {
      fetchImpl: async () => new Response("ok", { status: 200 }),
      persist,
    });
    expect(res.sent).toEqual(["webhook"]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0]![1].correlationId).toBe("cfgwarn_test");
    expect(res.persisted).toBe(true);
  });

  it("발송을 건너뛴 경우에도 기록을 저장한다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY"] = "0";
    const persist = vi.fn();
    const res = await notifyConfigWarning(warning, { persist });
    delete process.env["CLEANUP_ALERT_CONFIG_NOTIFY"];
    expect(res.skipped).toBe("disabled");
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("저장 훅 실패가 알림 결과를 깨뜨리지 않는다", async () => {
    const res = await notifyConfigWarning(warning, {
      fetchImpl: async () => new Response("ok", { status: 200 }),
      persist: () => {
        throw new Error("db down");
      },
    });
    expect(res.sent).toEqual(["webhook"]);
    expect(res.persisted).toBe(false);
  });
});

describe("대시보드 검색/필터", () => {
  const rows: ConfigFallbackAlertRow[] = [
    {
      id: "1",
      correlation_id: "cfgwarn_aaa",
      scope: "cleanup_alert_email_config",
      env_key: "CLEANUP_ALERT_LOG_LEVEL",
      raw_value: "verbose",
      reason: "허용값이 아닙니다",
      fallback_value: "debug",
      detail: {},
      channels_sent: ["webhook"],
      notify_skipped: null,
      notify_errors: [],
      created_at: new Date().toISOString(),
    },
    {
      id: "2",
      correlation_id: "cfgwarn_bbb",
      scope: "cleanup_alert_email_config",
      env_key: "CLEANUP_ALERT_LOG_SAMPLE_RATE",
      raw_value: "5",
      reason: "0~1 범위를 벗어나 보정했습니다",
      fallback_value: "1",
      detail: {},
      channels_sent: [],
      notify_skipped: "cooldown",
      notify_errors: [{ channel: "email", error: "resend 500" }],
      created_at: new Date().toISOString(),
    },
  ];

  it("상관관계 ID로 검색한다", () => {
    expect(filterAlerts(rows, "cfgwarn_bbb", "all", "all").map((r) => r.id)).toEqual(["2"]);
  });
  it("원인 텍스트로 검색한다", () => {
    expect(filterAlerts(rows, "범위를 벗어나", "all", "all").map((r) => r.id)).toEqual(["2"]);
  });
  it("환경변수 키로 필터링한다", () => {
    expect(filterAlerts(rows, "", "CLEANUP_ALERT_LOG_LEVEL", "all").map((r) => r.id)).toEqual([
      "1",
    ]);
  });
  it("발송 상태로 필터링한다", () => {
    expect(filterAlerts(rows, "", "all", "sent").map((r) => r.id)).toEqual(["1"]);
    expect(filterAlerts(rows, "", "all", "skipped").map((r) => r.id)).toEqual(["2"]);
    expect(filterAlerts(rows, "", "all", "failed").map((r) => r.id)).toEqual(["2"]);
  });
});
