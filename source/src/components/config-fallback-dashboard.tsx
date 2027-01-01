import { useMemo, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SlaTrendChart } from "@/components/sla-trend-chart";
import { PeriodComparisonCard } from "@/components/period-comparison";
import { formatLeadTime } from "@/lib/alert-period-metrics";
import {
  summarizeHandlers,
  type ConfigFallbackAlertRow,
  type AlertStatusHistoryRow,
} from "@/lib/config-fallback-alerts";
import {
  comparePeriods,
  summarizeSlaTrend,
  summarizeLeadTimes,
  type TrendGranularity,
  type TrendRange,
  type TrendPreset,
} from "@/lib/config-fallback-sla";

export type DashboardFilters = {
  slaHours: number;
  trendGranularity: TrendGranularity;
  trendPreset: TrendPreset;
  customFrom: string;
  customTo: string;
};

type Props = {
  rows: ConfigFallbackAlertRow[];
  allHistory: AlertStatusHistoryRow[];
  handler: string;
  handlerName: (id: string) => string;
  setHandler: (id: string) => void;
  filters: DashboardFilters;
  updateFilters: (changes: Partial<DashboardFilters>) => void;
  trendRange: TrendRange;
  children: ReactNode;
};

export function ConfigFallbackDashboard({
  rows,
  allHistory,
  handler,
  handlerName,
  setHandler,
  filters,
  updateFilters,
  trendRange,
  children,
}: Props) {
  const { slaHours, trendGranularity, trendPreset, customFrom, customTo } = filters;
  const setSlaHours = (slaHours: number) => updateFilters({ slaHours });
  const handlerSummaries = useMemo(() => summarizeHandlers(allHistory), [allHistory]);
  const leadTimeSummaries = useMemo(
    () => summarizeLeadTimes(rows, allHistory, slaHours),
    [rows, allHistory, slaHours],
  );
  const overallLead = useMemo(() => {
    const total = leadTimeSummaries.reduce((a, s) => a + s.resolvedCount, 0);
    if (total === 0) return null;
    const avg = leadTimeSummaries.reduce((a, s) => a + s.avgLeadMs * s.resolvedCount, 0) / total;
    const met = leadTimeSummaries.reduce((a, s) => a + s.slaMet, 0);
    return { total, avg, met, rate: met / total };
  }, [leadTimeSummaries]);
  const slaTrend = useMemo(
    () => summarizeSlaTrend(rows, allHistory, slaHours, trendGranularity, trendRange),
    [rows, allHistory, slaHours, trendGranularity, trendRange],
  );
  const periodComparison = useMemo(
    () => comparePeriods(rows, allHistory, slaHours, trendRange),
    [rows, allHistory, slaHours, trendRange],
  );
  return (
    <>
      <section className="mb-6" aria-label="담당자별 처리 현황">
        <h2 className="mb-2 text-sm font-medium text-muted-foreground">담당자별 처리 현황</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {handlerSummaries.map((s) => (
            <button
              key={s.handlerId}
              type="button"
              onClick={() => setHandler(handler === s.handlerId ? "all" : s.handlerId)}
              className={`rounded-lg border p-4 text-left transition-colors ${
                handler === s.handlerId
                  ? "border-primary bg-primary/5"
                  : "border-border bg-card hover:bg-muted/50"
              }`}
              aria-pressed={handler === s.handlerId}
            >
              <p className="text-sm font-medium">{handlerName(s.handlerId)}</p>
              <p className="mt-1 text-2xl font-semibold">{s.changes}건</p>
              <p className="mt-1 text-xs text-muted-foreground">
                처리 중 {s.inProgress} · 해결 {s.resolved} · 재오픈 {s.reopened}
              </p>
              {s.lastChangedAt && (
                <p className="mt-1 text-xs text-muted-foreground">
                  최근 {new Date(s.lastChangedAt).toLocaleString("ko-KR")}
                </p>
              )}
            </button>
          ))}
          {handlerSummaries.length === 0 && (
            <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
              아직 상태를 변경한 담당자가 없습니다.
            </p>
          )}
        </div>
      </section>

      <section className="mb-6" aria-label="담당자별 처리 리드타임과 SLA 준수율">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">
            담당자별 처리 리드타임 · SLA 준수율
          </h2>
          <Select value={String(slaHours)} onValueChange={(v) => setSlaHours(Number(v))}>
            <SelectTrigger className="w-[160px]" aria-label="SLA 기준 시간">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="4">SLA 4시간</SelectItem>
              <SelectItem value="8">SLA 8시간</SelectItem>
              <SelectItem value="24">SLA 24시간</SelectItem>
              <SelectItem value="72">SLA 72시간</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {overallLead && (
          <p className="mb-3 text-xs text-muted-foreground">
            전체 해결 {overallLead.total}건 · 평균 리드타임 {formatLeadTime(overallLead.avg)} · SLA
            준수 {overallLead.met}건 ({Math.round(overallLead.rate * 100)}%)
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {leadTimeSummaries.map((s) => {
            const pct = Math.round(s.slaRate * 100);
            return (
              <button
                key={s.handlerId}
                type="button"
                onClick={() => setHandler(handler === s.handlerId ? "all" : s.handlerId)}
                className={`rounded-lg border p-4 text-left transition-colors ${
                  handler === s.handlerId
                    ? "border-primary bg-primary/5"
                    : "border-border bg-card hover:bg-muted/50"
                }`}
                aria-pressed={handler === s.handlerId}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{handlerName(s.handlerId)}</p>
                  <Badge
                    variant="outline"
                    className={
                      pct >= 90
                        ? "border-emerald-500/40 text-emerald-400"
                        : pct >= 70
                          ? "border-amber-500/40 text-amber-400"
                          : "border-destructive/40 text-destructive"
                    }
                  >
                    SLA {pct}%
                  </Badge>
                </div>
                <p className="mt-1 text-2xl font-semibold">{formatLeadTime(s.avgLeadMs)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  평균 리드타임 · 중앙값 {formatLeadTime(s.medianLeadMs)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  해결 {s.resolvedCount}건 중 {s.slaMet}건 기준 내
                </p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={
                      pct >= 90
                        ? "h-full bg-emerald-500"
                        : pct >= 70
                          ? "h-full bg-amber-500"
                          : "h-full bg-destructive"
                    }
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </button>
            );
          })}
          {leadTimeSummaries.length === 0 && (
            <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
              아직 해결 처리된 알림이 없어 리드타임을 계산할 수 없습니다.
            </p>
          )}
        </div>
      </section>

      <section className="mb-6" aria-label="담당자별 SLA 준수율 추세">
        <h2 className="mb-2 text-sm font-medium text-muted-foreground">
          SLA 준수율 추세 (주간 · 월간)
        </h2>
        <SlaTrendChart
          points={slaTrend}
          granularity={trendGranularity}
          onGranularityChange={(trendGranularity) => updateFilters({ trendGranularity })}
          preset={trendPreset}
          onPresetChange={(trendPreset) => updateFilters({ trendPreset })}
          customFrom={customFrom}
          customTo={customTo}
          onCustomFromChange={(customFrom) => updateFilters({ customFrom })}
          onCustomToChange={(customTo) => updateFilters({ customTo })}
          slaHours={slaHours}
          handlerName={handlerName}
          selectedHandler={handler}
          onSelectHandler={setHandler}
        />
      </section>

      <section className="mb-6 space-y-4" aria-label="실시간 운영 모니터링 대시보드">
        <div>
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">실시간 운영 모니터링</h2>
          <PeriodComparisonCard
            comparison={periodComparison}
            slaHours={slaHours}
            onSlaHoursChange={setSlaHours}
            showLegendToggle
          />
        </div>
        {children}
      </section>
    </>
  );
}
