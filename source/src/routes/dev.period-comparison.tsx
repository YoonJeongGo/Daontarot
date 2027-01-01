import { createFileRoute, notFound } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PeriodComparisonCard } from "@/components/period-comparison";
import { comparePeriods } from "@/lib/config-fallback-sla";
import {
  type AlertStatusHistoryRow,
  type ConfigFallbackAlertRow,
} from "@/lib/config-fallback-alerts";
import { getDevPeriodComparisonData } from "@/lib/dev-period-comparison.functions";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  setManualReduceMotion,
  useManualReduceMotion,
  useSystemReduceMotion,
} from "@/lib/motion-preference";

/**
 * 개발/E2E 전용 하네스 페이지.
 * 인증 없이 period-comparison 위젯을 고정 데이터로 렌더해
 * Playwright 로 모션 감소 동작과 시각 회귀를 검증한다.
 * 프로덕션 빌드에서는 렌더되지 않는다.
 */
export const Route = createFileRoute("/dev/period-comparison")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: DevPeriodComparison,
  head: () => ({
    meta: [
      { title: "기간 비교 검사 · 다온신타로" },
      {
        name: "description",
        content: "period-comparison 위젯의 모션 감소 동작을 확인하는 개발 전용 페이지입니다.",
      },
      { name: "robots", content: "noindex, nofollow" },
      { property: "og:title", content: "개발용 기간 비교 하네스" },
      {
        property: "og:description",
        content: "period-comparison 모션 감소 검증용 개발 페이지.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const FIXED_COMPARISON = {
  current: {
    resolved: 10,
    avgLeadMs: 3_600_000,
    medianLeadMs: 3_600_000,
    slaMet: 8,
    slaRate: 0.8,
  },
  previous: {
    resolved: 6,
    avgLeadMs: 7_200_000,
    medianLeadMs: 7_200_000,
    slaMet: 3,
    slaRate: 0.5,
  },
  currentRange: { from: "2026-08-01T00:00:00Z", to: "2026-08-08T00:00:00Z" },
  previousRange: { from: "2026-07-25T00:00:00Z", to: "2026-08-01T00:00:00Z" },
  delta: { resolved: 4, avgLeadMs: -3_600_000, slaRate: 0.3 },
};

/**
 * 이전 ?data=live 주소와 호환되지만 공개 개발 화면에는 고정 합성 데이터만
 * 제공한다. 실제 운영 데이터는 권한이 확인된 운영 화면에서 조회해야 한다.
 */
function useLiveComparison(enabled: boolean) {
  const [state, setState] = useState<{
    source: "fixture" | "live";
    rows: number;
    comparison: typeof FIXED_COMPARISON | null;
    ready: boolean;
  }>({ source: "fixture", rows: 0, comparison: null, ready: !enabled });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      let rows: ConfigFallbackAlertRow[] = [];
      let hist: AlertStatusHistoryRow[] = [];
      let since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      try {
        const res = await getDevPeriodComparisonData();
        if (res.available) {
          since = res.since || since;
          const [a, h] = JSON.parse(res.payload) as [
            ConfigFallbackAlertRow[],
            AlertStatusHistoryRow[],
          ];
          rows = a;
          hist = h;
        }
      } catch {
        rows = [];
      }
      if (cancelled) return;
      const comparison = rows.length
        ? comparePeriods(rows, hist, 24, {
            from: since,
            to: new Date().toISOString(),
          })
        : null;
      setState({
        source: comparison ? "live" : "fixture",
        rows: rows.length,
        comparison: comparison as typeof FIXED_COMPARISON | null,
        ready: true,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return state;
}

function DevPeriodComparison() {
  const manual = useManualReduceMotion();
  const system = useSystemReduceMotion();
  const [slaHours, setSlaHours] = useState(24);
  const [hydrated, setHydrated] = useState(false);
  const [live, setLive] = useState(false);
  useEffect(() => {
    setHydrated(true);
    setLive(new URLSearchParams(window.location.search).get("data") === "live");
  }, []);
  const liveState = useLiveComparison(live);

  if (!import.meta.env.DEV) {
    return (
      <main className="p-8">
        <h1 className="text-lg font-semibold">사용할 수 없는 페이지입니다</h1>
      </main>
    );
  }

  return (
    <main
      className="mx-auto max-w-3xl space-y-6 p-6"
      data-hydrated={hydrated ? "true" : "false"}
      data-source={liveState.ready ? liveState.source : "loading"}
      data-row-count={liveState.rows}
    >
      <h1 className="text-xl font-semibold">기간 비교 하네스</h1>
      <div className="flex items-center gap-3">
        <Label htmlFor="harness-reduce-motion" className="text-sm">
          애니메이션 줄이기
        </Label>
        <Switch
          id="harness-reduce-motion"
          checked={manual || system}
          disabled={system}
          onCheckedChange={(v) => setManualReduceMotion(v)}
        />
        <span data-testid="reduce-motion-state">{manual || system ? "reduced" : "normal"}</span>
      </div>
      <div data-testid="period-comparison-host">
        <PeriodComparisonCard
          comparison={liveState.comparison ?? FIXED_COMPARISON}
          slaHours={slaHours}
          onSlaHoursChange={setSlaHours}
        />
      </div>
    </main>
  );
}
