import { useCallback, useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  setManualReduceMotion,
  useManualReduceMotion,
  useSystemReduceMotion,
} from "@/lib/motion-preference";

/**
 * 관리자 화면 실시간 모니터링 섹션.
 *
 * 모션 감소(수동 토글 / OS 설정) 상태별로
 *  - period-comparison 전환 토큰(--pc-transition-duration)
 *  - 차트 재렌더 시간
 *  - 범례 열기/닫기 재렌더 시간
 *  - long task 기반 CPU 점유율 추정
 * 을 표시한다. 측정은 브라우저에서만 수행되며 서버 로직에 영향을 주지 않는다.
 */

type Sample = { last: number; avg: number; count: number };

const emptySample = (): Sample => ({ last: 0, avg: 0, count: 0 });

function pushSample(prev: Sample, value: number): Sample {
  const count = prev.count + 1;
  return { last: value, avg: (prev.avg * prev.count + value) / count, count };
}

const fmt = (n: number) => `${n.toFixed(1)}ms`;

export type MotionPerfMonitorProps = {
  /** 현재 표시 중인 알림 행 수 */
  rowCount?: number;
  /** 상태 변경 이력 건수 */
  statusChangeCount?: number;
  /** Realtime 채널 상태 */
  realtimeStatus?: string;
  /** 수신한 Realtime 이벤트 수 */
  realtimeEventCount?: number;
  /** 마지막 Realtime 이벤트 수신 시각(ISO) */
  lastRealtimeEventAt?: string | null;
  /** 데이터 재조회 진행 여부 */
  loading?: boolean;
};

export function MotionPerfMonitor({
  rowCount,
  statusChangeCount,
  realtimeStatus = "-",
  realtimeEventCount = 0,
  lastRealtimeEventAt = null,
  loading = false,
}: MotionPerfMonitorProps = {}) {
  const manual = useManualReduceMotion();
  const system = useSystemReduceMotion();
  const reduced = manual || system;

  const [transitionMs, setTransitionMs] = useState<string>("-");
  const [chart, setChart] = useState<Sample>(emptySample);
  const [legend, setLegend] = useState<Sample>(emptySample);
  const [screen, setScreen] = useState<Sample>(emptySample);
  const [header, setHeader] = useState<Sample>(emptySample);
  const [cpu, setCpu] = useState({ longTaskMs: 0, windowMs: 1, ratio: 0 });
  const [running, setRunning] = useState(false);
  const longTaskRef = useRef(0);
  const startedAt = useRef(Date.now());

  // 모션 상태가 바뀔 때마다 실제 적용된 전환 시간을 읽는다.
  useEffect(() => {
    const read = () => {
      const el = document.querySelector("[data-testid='period-comparison']") ?? document.body;
      const duration = getComputedStyle(el).transitionDuration.trim();
      setTransitionMs(duration && duration !== "0s" ? duration : "-");
    };
    read();
    const id = window.setTimeout(read, 50);
    return () => window.clearTimeout(id);
  }, [reduced]);

  // long task 기반 CPU 점유 추정
  useEffect(() => {
    if (typeof PerformanceObserver === "undefined") return;
    let obs: PerformanceObserver | undefined;
    try {
      obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTaskRef.current += entry.duration;
      });
      obs.observe({ type: "longtask", buffered: true });
    } catch {
      return;
    }
    const timer = window.setInterval(() => {
      const windowMs = Math.max(1, Date.now() - startedAt.current);
      setCpu({
        longTaskMs: longTaskRef.current,
        windowMs,
        ratio: longTaskRef.current / windowMs,
      });
    }, 1000);
    return () => {
      obs?.disconnect();
      window.clearInterval(timer);
    };
  }, []);

  // 관리자 화면과 고정 헤더의 첫 안정 프레임을 측정한다.
  useEffect(() => {
    const started = performance.now();
    const id = requestAnimationFrame(() => {
      const elapsed = performance.now() - started;
      setScreen((p) => pushSample(p, elapsed));
      setHeader((p) =>
        document.querySelector("[data-testid='site-header']") ? pushSample(p, elapsed) : p,
      );
    });
    return () => cancelAnimationFrame(id);
  }, []);

  // 차트 DOM 변경(재렌더) 소요 시간 측정
  useEffect(() => {
    const target = document.querySelector("[data-testid='period-comparison']");
    if (!target || typeof MutationObserver === "undefined") return;
    let pending = false;
    let t0 = 0;
    const mo = new MutationObserver(() => {
      if (!pending) {
        pending = true;
        t0 = performance.now();
        requestAnimationFrame(() => {
          pending = false;
          setChart((p) => pushSample(p, performance.now() - t0));
        });
      }
    });
    mo.observe(target, { subtree: true, childList: true, attributes: true });
    return () => mo.disconnect();
  }, []);

  const measureLegend = useCallback(async () => {
    setRunning(true);
    const toggle = document.querySelector<HTMLButtonElement>("[data-testid='legend-toggle']");
    if (!toggle) {
      setRunning(false);
      return;
    }
    for (let i = 0; i < 6; i++) {
      const t0 = performance.now();
      toggle.click();
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      setLegend((p) => pushSample(p, performance.now() - t0));
      await new Promise((r) => setTimeout(r, 120));
    }
    setRunning(false);
  }, []);

  // Realtime 이벤트 수신 → 화면(행 수) 반영까지 걸린 시간
  const [refresh, setRefresh] = useState<Sample>(emptySample);
  const pendingEventAt = useRef<number | null>(null);
  useEffect(() => {
    if (!lastRealtimeEventAt) return;
    pendingEventAt.current = new Date(lastRealtimeEventAt).getTime();
  }, [lastRealtimeEventAt]);
  useEffect(() => {
    if (loading) return;
    const at = pendingEventAt.current;
    if (at == null) return;
    pendingEventAt.current = null;
    setRefresh((p) => pushSample(p, Math.max(0, Date.now() - at)));
  }, [rowCount, statusChangeCount, loading]);

  const lastEventLabel = lastRealtimeEventAt
    ? new Date(lastRealtimeEventAt).toLocaleTimeString("ko-KR")
    : "-";

  const connected = realtimeStatus === "SUBSCRIBED" || realtimeStatus === "POLLING";
  const realtimeLabel =
    realtimeStatus === "SUBSCRIBED"
      ? "실시간 연결됨"
      : realtimeStatus === "POLLING"
        ? "자동 갱신 중"
        : `실시간 ${realtimeStatus}`;

  return (
    <Card
      data-testid="motion-perf-monitor"
      aria-live="polite"
      data-realtime-status={realtimeStatus}
      data-refresh-last-ms={refresh.last.toFixed(1)}
    >
      <CardHeader className="flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-base">실시간 · 모션 성능 대시보드</CardTitle>
        <div className="flex items-center gap-2">
          <Badge variant={connected ? "default" : "destructive"} data-testid="mpm-realtime-state">
            {realtimeLabel}
          </Badge>
          <Badge variant={reduced ? "default" : "secondary"} data-testid="mpm-motion-state">
            {reduced ? "모션 감소 ON" : "모션 감소 OFF"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Metric
            label="알림 수"
            value={rowCount == null ? "-" : `${rowCount}건`}
            testId="mpm-row-count"
          />
          <Metric
            label="상태 변경 수"
            value={statusChangeCount == null ? "-" : `${statusChangeCount}건`}
            testId="mpm-status-changes"
          />
          <Metric
            label="실시간 이벤트"
            value={`${realtimeEventCount}회`}
            testId="mpm-realtime-events"
          />
          <Metric label="마지막 이벤트" value={lastEventLabel} testId="mpm-last-event" />
          <Metric
            label="차트 갱신 지연"
            value={
              refresh.count === 0
                ? loading
                  ? "갱신 중…"
                  : "-"
                : `${fmt(refresh.last)} / 평균 ${fmt(refresh.avg)}`
            }
            testId="mpm-refresh"
          />
        </dl>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="전환 토큰" value={transitionMs} testId="mpm-transition" />
          <Metric
            label="전체 화면 렌더"
            value={`${fmt(screen.last)} / 평균 ${fmt(screen.avg)}`}
            testId="mpm-screen"
          />
          <Metric
            label="고정 헤더 렌더"
            value={`${fmt(header.last)} / 평균 ${fmt(header.avg)}`}
            testId="mpm-header"
          />
          <Metric
            label="차트 재렌더"
            value={`${fmt(chart.last)} / 평균 ${fmt(chart.avg)}`}
            testId="mpm-chart"
          />
          <Metric
            label="범례 재렌더"
            value={`${fmt(legend.last)} / 평균 ${fmt(legend.avg)}`}
            testId="mpm-legend"
          />
          <Metric
            label="CPU(long task)"
            value={`${(cpu.ratio * 100).toFixed(1)}% · ${cpu.longTaskMs.toFixed(0)}ms`}
            testId="mpm-cpu"
          />
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void measureLegend()}
            disabled={running}
          >
            {running ? "측정 중…" : "범례 재렌더 측정"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setManualReduceMotion(!manual)}
            data-testid="mpm-toggle-motion"
          >
            {manual ? "애니메이션 줄이기 끄기" : "애니메이션 줄이기 켜기"}
          </Button>
          <span className="text-xs text-muted-foreground">OS 설정: {system ? "감소" : "일반"}</span>
        </div>
      </CardContent>
    </Card>
  );
}

function Metric({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="rounded-md border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm font-medium tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}
