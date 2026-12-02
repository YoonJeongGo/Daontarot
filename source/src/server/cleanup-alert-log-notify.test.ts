import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  notifyConfigWarning,
  resetConfigNotifyState,
  installConfigWarningNotifier,
  uninstallConfigWarningNotifier,
  buildConfigWarningDetail,
} from "./cleanup-alert-log-notify";
import {
  resolveLogConfigWithWarnings,
  resetLogConfigWarnings,
  invalidateLogConfigCache,
  type CleanupAlertLogConfigWarning,
} from "./cleanup-alert-log";

const KEYS = [
  "CLEANUP_ALERT_CONFIG_NOTIFY",
  "CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL",
  "CLEANUP_ALERT_CONFIG_NOTIFY_EMAILS",
  "CLEANUP_ALERT_CONFIG_NOTIFY_FROM",
  "CLEANUP_ALERT_CONFIG_NOTIFY_COOLDOWN_MS",
  "RESEND_API_KEY",
  "CLEANUP_ALERT_LOG_LEVEL",
];
let saved: Record<string, string | undefined> = {};

const warning: CleanupAlertLogConfigWarning = {
  scope: "cleanup_alert_email_config",
  key: "CLEANUP_ALERT_LOG_LEVEL",
  raw: "verbose",
  reason: "허용값이 아닙니다",
  fallback: "debug",
};

const okFetch = () =>
  vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  resetConfigNotifyState();
  resetLogConfigWarnings();
  invalidateLogConfigCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  uninstallConfigWarningNotifier();
  resetLogConfigWarnings();
  invalidateLogConfigCache();
});

describe("설정 폴백 알림 연동", () => {
  it("redacts provider and persistence exceptions in results, callbacks, and logs", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_EMAILS"] = "fixture@example.invalid";
    process.env["RESEND_API_KEY"] = "synthetic-key";
    const logs = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errors: unknown[] = [];
    const result = await notifyConfigWarning(warning, {
      fetchImpl: async () => {
        throw new Error("private@example.invalid SECRET");
      },
      onError: (error) => errors.push(error),
      persist: async () => {
        throw new Error("private@example.invalid SECRET");
      },
    });
    expect(result.errors).toEqual([
      { channel: "webhook", error: "webhook_network_error" },
      { channel: "email", error: "email_network_error" },
    ]);
    expect(result.persisted).toBe(false);
    expect(JSON.stringify({ result, errors, logs: logs.mock.calls })).not.toMatch(
      /SECRET|private@example/,
    );
    expect(JSON.stringify(logs.mock.calls)).toContain(result.correlationId);
  });
  it("aborts a hanging config notification after 30 seconds", async () => {
    vi.useFakeTimers();
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    const result = notifyConfigWarning(warning, {
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("SECRET")));
        }),
      persist: false,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await result).errors).toEqual([{ channel: "webhook", error: "webhook_timeout" }]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("채널이 없으면 아무것도 보내지 않는다", async () => {
    const r = await notifyConfigWarning(warning, { fetchImpl: okFetch() });
    expect(r.skipped).toBe("no_channel");
    expect(r.sent).toEqual([]);
  });

  it("웹훅이 설정되면 POST로 전송한다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    const f = okFetch();
    const r = await notifyConfigWarning(warning, { fetchImpl: f });
    expect(r.sent).toContain("webhook");
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://hooks.example/x");
    expect(JSON.parse((init as RequestInit).body as string).key).toBe("CLEANUP_ALERT_LOG_LEVEL");
  });

  it("이메일 수신자와 API 키가 있으면 메일도 보낸다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_EMAILS"] = "a@x.com, b@x.com";
    process.env["RESEND_API_KEY"] = "re_test";
    const f = okFetch();
    const r = await notifyConfigWarning(warning, { fetchImpl: f });
    expect(r.sent).toEqual(["email"]);
    const body = JSON.parse(
      ((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body.to).toEqual(["a@x.com", "b@x.com"]);
  });

  it("명시적으로 비활성화하면 보내지 않는다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY"] = "0";
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    const r = await notifyConfigWarning(warning, { fetchImpl: okFetch() });
    expect(r.skipped).toBe("disabled");
  });

  it("쿨다운 내 동일 경고는 재전송하지 않는다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_COOLDOWN_MS"] = "1000";
    let t = 0;
    const f = okFetch();
    const deps = { fetchImpl: f, now: () => t };
    expect((await notifyConfigWarning(warning, deps)).sent).toContain("webhook");
    t = 500;
    expect((await notifyConfigWarning(warning, deps)).skipped).toBe("cooldown");
    t = 1500;
    expect((await notifyConfigWarning(warning, deps)).sent).toContain("webhook");
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
  });

  it("다른 경고는 쿨다운을 공유하지 않는다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    const f = okFetch();
    await notifyConfigWarning(warning, { fetchImpl: f, now: () => 0 });
    await notifyConfigWarning(
      { ...warning, key: "CLEANUP_ALERT_LOG_SAMPLE_RATE", raw: "abc" },
      { fetchImpl: f, now: () => 0 },
    );
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
  });

  it("전송 실패는 예외 없이 기록되고 다음 경고에서 재시도된다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    const f = vi.fn(async () => new Response("nope", { status: 500 }));
    const errors: unknown[] = [];
    const r = await notifyConfigWarning(warning, {
      fetchImpl: f as unknown as typeof fetch,
      now: () => 0,
      onError: (e) => errors.push(e),
    });
    expect(r.sent).toEqual([]);
    expect(r.errors[0]?.channel).toBe("webhook");
    expect(errors.length).toBe(1);
    await notifyConfigWarning(warning, {
      fetchImpl: f as unknown as typeof fetch,
      now: () => 0,
    });
    expect(f.mock.calls.length).toBe(2);
  });

  it("설치 후 실제 잘못된 환경변수 폴백에서 알림이 발화한다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "verbose";
    const f = okFetch();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installConfigWarningNotifier({ fetchImpl: f });
    const { config, warnings } = resolveLogConfigWithWarnings();
    expect(config.level).toBe("debug");
    expect(warnings.length).toBe(1);
    await vi.waitFor(() =>
      expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1),
    );
    warn.mockRestore();
  });

  it("웹훅 payload에 폴백 환경값과 검증 에러 상세 JSON이 첨부된다", async () => {
    process.env["CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL"] = "https://hooks.example/x";
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "verbose";
    const f = okFetch();
    await notifyConfigWarning(warning, { fetchImpl: f });
    const body = JSON.parse(
      ((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body.detail.invalid).toMatchObject({
      key: "CLEANUP_ALERT_LOG_LEVEL",
      raw: "verbose",
      fallback: "debug",
    });
    expect(body.detail.env["CLEANUP_ALERT_LOG_LEVEL"]).toEqual({
      raw: "verbose",
      valid: false,
    });
    expect(body.detail.effectiveConfig.level).toBe("debug");
    expect(body.detail.validationErrors.length).toBeGreaterThan(0);
  });

  it("상세 JSON은 다른 환경값과 허용값도 함께 담는다", () => {
    process.env["CLEANUP_ALERT_LOG_LEVEL"] = "verbose";
    const d = buildConfigWarningDetail(warning);
    expect(d.invalid.expected).toContain("debug");
    expect(d.env["CLEANUP_ALERT_LOG_SAMPLE_RATE"]).toEqual({ raw: null, valid: true });
    expect(typeof d.detectedAt).toBe("string");
  });
});

describe("상관관계 ID 추적", () => {
  it("경고에 상관관계 ID가 생성되고 payload/결과/상세에 동일하게 포함된다", async () => {
    process.env.CLEANUP_ALERT_LOG_LEVEL = "verbose";
    const { warnings } = resolveLogConfigWithWarnings();
    const w = warnings[0]!;
    expect(w.correlationId).toMatch(/^cfgwarn_/);

    process.env.CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL = "https://hooks.example.com/x";
    const fetchImpl = okFetch();
    const r = await notifyConfigWarning(w, { fetchImpl });
    expect(r.correlationId).toBe(w.correlationId);

    const body = JSON.parse(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body,
    );
    expect(body.correlationId).toBe(w.correlationId);
    expect(body.detail.correlationId).toBe(w.correlationId);
    expect(body.text).toContain(w.correlationId!);
  });

  it("상관관계 ID가 없는 경고에도 새 ID를 만들어 사용한다", async () => {
    process.env.CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL = "https://hooks.example.com/x";
    const fetchImpl = okFetch();
    const r = await notifyConfigWarning(warning, { fetchImpl });
    expect(r.correlationId).toMatch(/^cfgwarn_/);
    const body = JSON.parse(
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body,
    );
    expect(body.correlationId).toBe(r.correlationId);
  });

  it("서버 로그에 동일한 상관관계 ID가 기록된다", async () => {
    process.env.CLEANUP_ALERT_CONFIG_NOTIFY_WEBHOOK_URL = "https://hooks.example.com/x";
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((m) => logs.push(String(m)));
    const r = await notifyConfigWarning(warning, { fetchImpl: okFetch() });
    spy.mockRestore();
    const traced = logs
      .map((l) => JSON.parse(l))
      .filter((o) => o.scope === "cleanup_alert_email_config_notify");
    expect(traced.map((o) => o.event)).toEqual(
      expect.arrayContaining(["notify_start", "send_ok", "notify_finished"]),
    );
    expect(traced.every((o) => o.correlationId === r.correlationId)).toBe(true);
  });
});
