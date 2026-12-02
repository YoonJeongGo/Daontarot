import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { logBc, sendPing } from "@/lib/bc-debug";

type TestResult = {
  before: number;
  after: number;
  expectedDelta: number;
  passed: boolean;
  ts: number;
  stage: "ping" | "badge";
  reason?: string;
  pingTabs?: string[];
  attempts: number;
  maxAttempts: number;
};

function readBadgeCount(): number {
  if (typeof document === "undefined") return 0;
  const el = document.querySelector<HTMLElement>('[data-testid="mypage-unread-badge"]');
  if (!el) return 0;
  return Number(el.dataset.unreadCount ?? "0");
}

export function BcTestPanel() {
  const { user } = useAuth();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [count, setCount] = useState(() => {
    if (typeof window === "undefined") return 1;
    const v = Number(localStorage.getItem("bc-test-count"));
    return Number.isFinite(v) && v >= 1 && v <= 20 ? v : 1;
  });
  const [maxAttempts, setMaxAttempts] = useState(() => {
    if (typeof window === "undefined") return 3;
    const v = Number(localStorage.getItem("bc-test-maxAttempts"));
    return Number.isFinite(v) && v >= 1 && v <= 10 ? v : 3;
  });
  const [retryDelay, setRetryDelay] = useState(() => {
    if (typeof window === "undefined") return 300;
    const v = Number(localStorage.getItem("bc-test-retryDelay"));
    return Number.isFinite(v) && v >= 100 && v <= 5000 ? v : 300;
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    localStorage.setItem("bc-test-count", String(count));
  }, [count]);
  useEffect(() => {
    localStorage.setItem("bc-test-maxAttempts", String(maxAttempts));
  }, [maxAttempts]);
  useEffect(() => {
    localStorage.setItem("bc-test-retryDelay", String(retryDelay));
  }, [retryDelay]);

  const runOnce = async (): Promise<TestResult> => {
    const now = Date.now();
    const ping = await sendPing("notifications-sync");
    if (ping.tabIds.length === 0) {
      return {
        before: readBadgeCount(),
        after: readBadgeCount(),
        expectedDelta: 0,
        passed: false,
        ts: now,
        stage: "ping",
        reason: "다른 탭에서 PONG 응답이 없습니다. 마이페이지를 다른 탭에서 열어두세요.",
        pingTabs: [],
        attempts: 0,
        maxAttempts,
      };
    }
    const before = readBadgeCount();
    const ids = Array.from({ length: count }, (_, i) => `sim-${Date.now()}-${i}`);
    const msg = { type: "read" as const, userId: user!.id, ids };
    try {
      const bc = new BroadcastChannel("notifications-sync");
      bc.postMessage(msg);
      logBc("send", "test-panel:simulate-other-tab", "notifications-sync", msg);
      bc.close();
    } catch {
      /* unsupported */
    }
    let min = before;
    const deadline = Date.now() + 600;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
      const v = readBadgeCount();
      if (v < min) min = v;
    }
    const expectedDelta = Math.min(before, count);
    const observedDelta = before - min;
    const passed = observedDelta >= expectedDelta;
    return {
      before,
      after: min,
      expectedDelta,
      passed,
      ts: Date.now(),
      stage: "badge",
      pingTabs: ping.tabIds,
      reason: passed
        ? undefined
        : `배지가 ${observedDelta} 감소했지만 기대값은 ${expectedDelta} 이상입니다.`,
      attempts: 0,
      maxAttempts,
    };
  };

  const runTest = async () => {
    if (!user) return;
    setRunning(true);
    setResult(null);
    setAttempt(0);
    let last: TestResult | null = null;
    for (let i = 1; i <= maxAttempts; i++) {
      setAttempt(i);
      last = await runOnce();
      last.attempts = i;
      last.maxAttempts = maxAttempts;
      if (last.passed) break;
      if (i < maxAttempts) {
        await new Promise((r) => setTimeout(r, retryDelay));
      }
    }
    setResult(last);
    setRunning(false);
  };

  if (!user) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 w-80 rounded-md border border-border/60 bg-background/95 shadow-lg backdrop-blur">
      <div className="border-b border-border/40 px-3 py-2">
        <div className="text-xs font-medium">BC 테스트 모드</div>
        <p className="mt-0.5 text-[10px] text-muted-foreground">
          다른 탭에서 알림 {count}개를 읽음 처리한 것을 시뮬레이션하고 배지가 즉시 감소했는지
          검증합니다.
        </p>
      </div>
      <div className="space-y-2 px-3 py-2">
        <div className="flex items-center gap-2 text-[11px]">
          <label htmlFor="bc-test-count">읽음 처리 개수</label>
          <input
            id="bc-test-count"
            type="number"
            min={1}
            max={20}
            value={count}
            onChange={(e) => setCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
            className="h-7 w-14 rounded border border-border/60 bg-background px-1 text-[11px]"
          />
          <label htmlFor="bc-test-retries">재시도</label>
          <input
            id="bc-test-retries"
            type="number"
            min={1}
            max={10}
            value={maxAttempts}
            onChange={(e) => setMaxAttempts(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
            className="h-7 w-12 rounded border border-border/60 bg-background px-1 text-[11px]"
          />
          <label htmlFor="bc-test-delay">대기</label>
          <input
            id="bc-test-delay"
            type="number"
            min={100}
            max={5000}
            step={100}
            value={retryDelay}
            onChange={(e) =>
              setRetryDelay(Math.max(100, Math.min(5000, Number(e.target.value) || 300)))
            }
            className="h-7 w-14 rounded border border-border/60 bg-background px-1 text-[11px]"
          />
          <span className="text-[11px] text-muted-foreground">ms</span>
          <Button
            size="sm"
            variant="gold"
            className="ml-auto h-7 text-[11px]"
            disabled={running}
            onClick={runTest}
          >
            {running ? `시도 ${attempt}/${maxAttempts}…` : "시뮬레이션 실행"}
          </Button>
        </div>
        <div className="text-[11px] text-muted-foreground">
          현재 배지: <span className="font-mono">{readBadgeCount()}</span>
        </div>
        {result && (
          <div
            className={
              "rounded border px-2 py-1.5 text-[11px] font-mono " +
              (result.passed
                ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-destructive/60 bg-destructive/10 text-destructive")
            }
          >
            <div className="flex items-center justify-between">
              <span>
                {result.passed ? "PASS ✓" : "FAIL ✗"}
                <span className="ml-1 text-muted-foreground">
                  [{result.stage === "ping" ? "PING" : "BADGE"}]
                </span>
              </span>
              <span className="text-muted-foreground">
                {new Date(result.ts).toLocaleTimeString("ko-KR")}
              </span>
            </div>
            {result.stage === "badge" && (
              <div className="mt-0.5 text-muted-foreground">
                before={result.before} → after={result.after} (Δ≥{result.expectedDelta})
              </div>
            )}
            {result.pingTabs && result.pingTabs.length > 0 && (
              <div className="mt-0.5 text-muted-foreground">
                응답 탭: {result.pingTabs.join(", ")}
              </div>
            )}
            {result.reason && <div className="mt-0.5 text-muted-foreground">{result.reason}</div>}
            <div className="mt-0.5 text-muted-foreground">
              시도 {result.attempts}/{result.maxAttempts}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
