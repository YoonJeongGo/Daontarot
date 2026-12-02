import { useEffect, useId, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { isReducedMotion } from "@/lib/motion-preference";

import type { TooltipProps } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatLeadTime, type PeriodComparison } from "@/routes/admin.config-fallback-alerts";
import { X } from "lucide-react";

const LEGEND_OPEN_KEY = "period-comparison:legend-open";

function fmtDate(iso: string) {
  return iso.slice(0, 10);
}

function DeltaBadge({
  value,
  goodWhenPositive,
  format,
}: {
  value: number;
  goodWhenPositive: boolean;
  format: (v: number) => string;
}) {
  const neutral = Math.abs(value) < 1e-9;
  const good = goodWhenPositive ? value > 0 : value < 0;
  return (
    <Badge
      variant="outline"
      className={
        neutral
          ? "border-border text-muted-foreground"
          : good
            ? "border-emerald-500/40 text-emerald-400"
            : "border-destructive/40 text-destructive"
      }
    >
      {neutral ? "변화 없음" : `${value > 0 ? "▲" : "▼"} ${format(Math.abs(value))}`}
    </Badge>
  );
}

type ChartRow = {
  metric: string;
  직전: number;
  최근: number;
  delta: number;
  goodWhenPositive: boolean;
  format: (v: number) => string;
};

type LegendItem = {
  value: string;
  type: "rect" | "square" | "circle" | "line";
  id?: string;
  color?: string;
};

// 차트 밖(모바일 하단)에 직접 렌더링하는 범례 항목. recharts 가 payload 를
// 주입해 주지 않는 위치이므로 동일한 순서의 고정 항목을 사용한다.
const EXTERNAL_LEGEND_ITEMS: LegendItem[] = [
  { value: "직전", type: "rect" },
  { value: "최근", type: "rect" },
];

function isElementInViewport(el: Element) {
  const rect = el.getBoundingClientRect();
  return (
    rect.top >= 0 &&
    rect.left >= 0 &&
    rect.bottom <= window.innerHeight &&
    rect.right <= window.innerWidth
  );
}

function PatternLegend({
  payload,
  compact,
  id,
  selectable = false,
  selectedIndex = 0,
  activeIndex,
  onActiveChange,
  onSelect,
}: {
  payload?: LegendItem[];
  compact?: boolean;
  id?: string;
  selectable?: boolean;
  selectedIndex?: number;
  activeIndex?: number;
  onActiveChange?: (index: number) => void;
  onSelect?: (index: number) => void;
}) {
  const activeItemRef = useRef<HTMLLIElement | null>(null);
  const active = activeIndex ?? selectedIndex;

  useEffect(() => {
    if (selectable && activeItemRef.current) {
      // 활성(포커스) 항목으로 포커스를 이동합니다. preventScroll로 브라우저 기본
      // 스크롤을 막고, 필요할 때만 아래 scrollIntoView로 제어합니다.
      activeItemRef.current.focus({ preventScroll: true });
      if (!isElementInViewport(activeItemRef.current)) {
        // OS 설정 또는 앱 설정의 수동 토글 중 하나라도 켜져 있으면 즉시 이동.
        const reduced = isReducedMotion();
        activeItemRef.current.scrollIntoView({
          behavior: reduced ? "auto" : "smooth",
          block: "nearest",
          inline: "nearest",
        });
      }
    }
  }, [selectable, active]);

  if (!payload) return null;

  const itemClass = compact
    ? "flex items-center gap-1.5 text-[11px] leading-tight text-muted-foreground"
    : "flex items-center gap-2 text-xs text-muted-foreground";
  const size = compact ? 12 : 16;

  function handleKeyDown(event: React.KeyboardEvent<HTMLLIElement>) {
    if (!selectable || !payload || payload.length === 0) return;
    const count = payload.length;
    let next = active;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      next = (active + 1) % count;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      next = (active - 1 + count) % count;
    } else if (event.key === "Home") {
      event.preventDefault();
      next = 0;
    } else if (event.key === "End") {
      event.preventDefault();
      next = count - 1;
    } else if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
      // Enter/Space로 현재 활성 항목의 선택을 확정합니다.
      event.preventDefault();
      onSelect?.(active);
      return;
    }
    if (next !== active) {
      onActiveChange?.(next);
    }
  }

  return (
    <ul
      id={id}
      role={selectable ? "listbox" : undefined}
      aria-label={selectable ? undefined : "차트 범례: 직전 기간과 최근 기간의 패턴 안내"}
      aria-multiselectable={selectable ? false : undefined}
      aria-activedescendant={selectable && id ? `${id}-opt-${active}` : undefined}
      className={`flex flex-wrap items-center justify-center py-2 ${
        compact ? "gap-x-3 gap-y-1" : "gap-x-6 gap-y-2"
      }`}
    >
      {payload.map((entry, index) => {
        const isPrev = entry.value === "직전";
        const patternId = isPrev ? "url(#slaPatternPrev)" : "url(#slaPatternCurr)";
        const label = isPrev ? "직전 기간" : "최근 기간";
        const selected = selectable && index === selectedIndex;
        const isActive = selectable && index === active;
        return (
          <li
            key={`legend-${index}`}
            id={id ? `${id}-opt-${index}` : undefined}
            ref={isActive ? activeItemRef : undefined}
            role={selectable ? "option" : undefined}
            aria-selected={selectable ? selected : undefined}
            tabIndex={selectable ? (isActive ? 0 : -1) : 0}
            onKeyDown={handleKeyDown}
            onClick={() => {
              if (!selectable) return;
              onActiveChange?.(index);
              onSelect?.(index);
            }}
            className={`
              ${itemClass} pc-transition cursor-default rounded-md px-2 py-1
              ${selected ? "bg-accent font-medium text-accent-foreground shadow-sm ring-2 ring-ring" : ""}
              ${isActive && !selected ? "ring-1 ring-ring/50" : ""}
              focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:focus-visible:ring-1
            `}
          >
            <svg width={size} height={size} aria-hidden="true" className="shrink-0">
              <rect
                width={size}
                height={size}
                rx="3"
                fill={patternId}
                stroke="var(--foreground)"
                strokeOpacity={0.6}
                strokeWidth={1}
              />
            </svg>
            <span className="whitespace-nowrap">{label}</span>
          </li>
        );
      })}
    </ul>
  );
}

function CustomTooltip({ active, payload, label }: TooltipProps<number, string>) {
  if (!active || !payload || payload.length === 0) return null;

  const row = payload[0].payload as ChartRow;
  const prev = payload.find((p) => p.name === "직전")?.value as number | undefined;
  const curr = payload.find((p) => p.name === "최근")?.value as number | undefined;

  const neutral = Math.abs(row.delta) < 1e-9;
  const good = row.goodWhenPositive ? row.delta > 0 : row.delta < 0;

  return (
    <div className="rounded-lg border border-border bg-popover p-3 shadow-sm">
      <p className="mb-2 text-xs font-medium text-muted-foreground">{label}</p>
      <div className="space-y-1.5">
        {typeof prev === "number" && (
          <div className="flex items-center justify-between gap-4 text-xs">
            <span className="text-muted-foreground">직전 기간</span>
            <span className="font-medium text-foreground">{row.format(prev)}</span>
          </div>
        )}
        {typeof curr === "number" && (
          <div className="flex items-center justify-between gap-4 text-xs">
            <span className="text-muted-foreground">최근 기간</span>
            <span className="font-medium text-foreground">{row.format(curr)}</span>
          </div>
        )}
        <div className="mt-1 flex items-center justify-between gap-4 border-t border-border pt-1.5 text-xs">
          <span className="text-muted-foreground">증감</span>
          <span
            className={
              neutral
                ? "text-muted-foreground"
                : good
                  ? "font-medium text-emerald-400"
                  : "font-medium text-destructive"
            }
          >
            {neutral
              ? "변화 없음"
              : `${row.delta > 0 ? "▲" : "▼"} ${row.format(Math.abs(row.delta))}`}
          </span>
        </div>
      </div>
    </div>
  );
}

function SlaRateLabel({
  x,
  y,
  value,
  payload,
  compact,
}: {
  x?: number;
  y?: number;
  value?: number;
  payload?: ChartRow;
  compact?: boolean;
}) {
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof value !== "number" ||
    !payload ||
    !payload.metric.startsWith("SLA 준수율(%)") ||
    value === 0
  ) {
    return null;
  }
  return (
    <text
      x={x}
      y={y - (compact ? 5 : 7)}
      textAnchor="middle"
      className={`sla-rate-label fill-foreground font-bold ${compact ? "text-[9px]" : "text-[11px]"}`}
      style={{ textShadow: "0 0 3px color-mix(in oklab, var(--background) 90%, transparent)" }}
    >
      {`${value}%`}
    </text>
  );
}

/** 최근 기간과 직전 동일 길이 기간의 SLA·리드타임 비교 위젯. */
export function PeriodComparisonCard({
  comparison,
  slaHours,
  onSlaHoursChange,
  showLegendToggle = false,
}: {
  comparison: PeriodComparison | null;
  slaHours: number;
  onSlaHoursChange?: (hours: number) => void;
  /** 관리자 성능 측정처럼 데스크톱에서도 범례 전환을 측정할 때 사용합니다. */
  showLegendToggle?: boolean;
}) {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState(640);
  const [selectedLegendIndex, setSelectedLegendIndex] = useState(0);
  const [activeLegendIndex, setActiveLegendIndex] = useState(0);
  const [legendOpen, setLegendOpen] = useState(true);
  const legendToggleRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const legendId = useId();
  const legendInstructionsId = useId();
  const legendLiveId = useId();
  const selectedLegendLabel = selectedLegendIndex === 0 ? "직전 기간" : "최근 기간";
  const activeLegendLabel = activeLegendIndex === 0 ? "직전 기간" : "최근 기간";

  // 마지막으로 열어둔 범례 상태를 새로고침 후에도 복원합니다.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LEGEND_OPEN_KEY);
      if (saved !== null) setLegendOpen(saved === "1");
    } catch {
      /* localStorage 접근 불가 시 기본값 유지 */
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(LEGEND_OPEN_KEY, legendOpen ? "1" : "0");
    } catch {
      /* 무시 */
    }
  }, [legendOpen]);

  useEffect(() => {
    if (!legendOpen && restoreFocus.current) {
      restoreFocus.current = false;
      requestAnimationFrame(() => {
        legendToggleRef.current?.focus();
      });
    }
  }, [legendOpen]);

  useEffect(() => {
    const el = chartRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setChartWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [comparison]);

  const compact = chartWidth < 480;
  const veryNarrow = chartWidth < 340;

  const slaSelect = onSlaHoursChange ? (
    <Select value={String(slaHours)} onValueChange={(v) => onSlaHoursChange(Number(v))}>
      <SelectTrigger className="h-8 w-[150px]" aria-label="비교 SLA 기준 시간">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="4">SLA 4시간</SelectItem>
        <SelectItem value="8">SLA 8시간</SelectItem>
        <SelectItem value="24">SLA 24시간</SelectItem>
        <SelectItem value="72">SLA 72시간</SelectItem>
      </SelectContent>
    </Select>
  ) : null;

  if (!comparison) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6">
        {slaSelect && <div className="mb-3 flex justify-end">{slaSelect}</div>}
        <p className="text-sm text-muted-foreground">
          기간 비교를 보려면 위 추세 위젯에서 최근 7/30/90일 또는 직접 기간을 선택하세요.
        </p>
      </div>
    );
  }

  const { current, previous, currentRange, previousRange, delta } = comparison;
  const data: ChartRow[] = [
    {
      metric: "해결 건수",
      직전: previous.resolved,
      최근: current.resolved,
      delta: delta.resolved,
      goodWhenPositive: true,
      format: (v) => `${v}건`,
    },
    {
      metric: `SLA 준수율(%) · ${slaHours}h`,
      직전: Math.round(previous.slaRate * 100),
      최근: Math.round(current.slaRate * 100),
      delta: delta.slaRate,
      goodWhenPositive: true,
      format: (v) => `${Math.round(v * 1000) / 10}%p`,
    },
    {
      metric: "평균 리드타임(시간)",
      직전: Math.round((previous.avgLeadMs / 3600000) * 10) / 10,
      최근: Math.round((current.avgLeadMs / 3600000) * 10) / 10,
      delta: delta.avgLeadMs,
      goodWhenPositive: false,
      format: (v) => formatLeadTime(v),
    },
  ];

  return (
    <div
      data-testid="period-comparison"
      className="pc-transition rounded-lg border border-border bg-card p-4"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          최근 {fmtDate(currentRange.from)} ~ {fmtDate(currentRange.to)} vs 직전{" "}
          {fmtDate(previousRange.from)} ~ {fmtDate(previousRange.to)}
        </p>
        <div className="flex items-center gap-2">
          <p className="text-xs font-medium text-primary">SLA 기준 {slaHours}시간</p>
          {slaSelect}
          {(compact || showLegendToggle) && (
            <Button
              ref={legendToggleRef}
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2 text-xs"
              aria-expanded={legendOpen}
              aria-controls={legendId}
              data-testid="legend-toggle"
              onClick={() => {
                if (legendOpen) {
                  restoreFocus.current = true;
                }
                setLegendOpen((open) => !open);
              }}
            >
              {legendOpen ? "범례 숨기기" : "범례 보기"}
            </Button>
          )}
        </div>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">해결 건수</p>
            <DeltaBadge value={delta.resolved} goodWhenPositive format={(v) => `${v}건`} />
          </div>
          <p className="mt-1 text-2xl font-semibold">{current.resolved}건</p>
          <p className="text-xs text-muted-foreground">직전 {previous.resolved}건</p>
        </div>

        <div className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">SLA 준수율</p>
            <DeltaBadge
              value={delta.slaRate}
              goodWhenPositive
              format={(v) => `${Math.round(v * 1000) / 10}%p`}
            />
          </div>
          <p className="mt-1 text-2xl font-semibold">{Math.round(current.slaRate * 100)}%</p>
          <p className="text-xs text-muted-foreground">
            직전 {Math.round(previous.slaRate * 100)}%
          </p>
        </div>

        <div className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">평균 리드타임</p>
            <DeltaBadge
              value={delta.avgLeadMs}
              goodWhenPositive={false}
              format={(v) => formatLeadTime(v)}
            />
          </div>
          <p className="mt-1 text-2xl font-semibold">
            {current.resolved ? formatLeadTime(current.avgLeadMs) : "-"}
          </p>
          <p className="text-xs text-muted-foreground">
            직전 {previous.resolved ? formatLeadTime(previous.avgLeadMs) : "-"}
          </p>
        </div>
      </div>

      <div className="mt-4">
        <div ref={chartRef} className={`w-full ${compact ? "h-60" : "h-64"}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              barGap={compact ? 2 : 4}
              barCategoryGap={compact ? "18%" : "28%"}
              margin={{
                top: compact ? 18 : 10,
                right: 8,
                left: 0,
                bottom: compact ? 8 : 8,
              }}
            >
              <defs>
                {/* 색각 이상용 고대비 패턴: 직전 기간 — 대각선 줄무늬 */}
                <pattern
                  id="slaPatternPrev"
                  width="8"
                  height="8"
                  patternUnits="userSpaceOnUse"
                  aria-hidden="true"
                >
                  <rect width="8" height="8" fill="var(--muted-foreground)" fillOpacity={0.35} />
                  <path
                    d="M0,8 L8,0 M-2,2 L2,-2 M6,10 L10,6"
                    stroke="var(--foreground)"
                    strokeWidth="1.5"
                  />
                </pattern>
                {/* 색각 이상용 고대비 패턴: 최근 기간 — 도트 */}
                <pattern
                  id="slaPatternCurr"
                  width="8"
                  height="8"
                  patternUnits="userSpaceOnUse"
                  aria-hidden="true"
                >
                  <rect width="8" height="8" fill="var(--primary)" fillOpacity={0.45} />
                  <circle cx="4" cy="4" r="2" fill="var(--gold)" />
                </pattern>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis
                dataKey="metric"
                interval={0}
                height={compact ? 48 : 30}
                angle={veryNarrow ? -25 : 0}
                textAnchor={veryNarrow ? "end" : "middle"}
                tick={{
                  fontSize: compact ? 9 : 11,
                  fill: "var(--muted-foreground)",
                }}
              />
              <YAxis
                width={compact ? 30 : 40}
                tick={{
                  fontSize: compact ? 9 : 11,
                  fill: "var(--muted-foreground)",
                }}
              />
              <Tooltip content={<CustomTooltip />} />
              {!compact && (!showLegendToggle || legendOpen) && (
                <Legend
                  verticalAlign="bottom"
                  wrapperStyle={{ paddingTop: 8 }}
                  content={<PatternLegend id={legendId} compact={false} />}
                />
              )}
              <Bar
                dataKey="직전"
                fill="url(#slaPatternPrev)"
                stroke="var(--foreground)"
                strokeOpacity={0.6}
                strokeWidth={1}
                radius={[4, 4, 0, 0]}
              >
                <LabelList content={<SlaRateLabel compact={compact} />} />
              </Bar>
              <Bar
                dataKey="최근"
                fill="url(#slaPatternCurr)"
                stroke="var(--foreground)"
                strokeOpacity={0.6}
                strokeWidth={1}
                radius={[4, 4, 0, 0]}
              >
                <LabelList content={<SlaRateLabel compact={compact} />} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* 모바일에서는 차트 영역 밖 하단에 레전드를 배치해 겹침 없이 항상 읽히도록 함 */}
        {compact && legendOpen && (
          <div
            role="region"
            aria-labelledby={legendId}
            aria-describedby={legendInstructionsId}
            aria-live="off"
            className="rounded-b-lg border-x border-b border-border bg-card px-2 pb-2 pt-1"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                restoreFocus.current = true;
                setLegendOpen(false);
              }
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span id={legendInstructionsId} className="sr-only">
                범례가 열려 있습니다. 위/아래 또는 좌우 화살표 키로 항목을 이동하고, Enter 또는
                Space 키로 선택을 확정할 수 있습니다.
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  restoreFocus.current = true;
                  setLegendOpen(false);
                }}
                aria-controls={legendId}
                aria-expanded={legendOpen}
                data-testid="legend-close"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                범례 닫기
              </Button>
            </div>
            <PatternLegend
              id={legendId}
              payload={EXTERNAL_LEGEND_ITEMS}
              compact
              selectable
              selectedIndex={selectedLegendIndex}
              activeIndex={activeLegendIndex}
              onActiveChange={setActiveLegendIndex}
              onSelect={setSelectedLegendIndex}
            />
            <div id={legendLiveId} aria-live="polite" aria-atomic="true" className="sr-only">
              {activeLegendLabel} 이동됨, {selectedLegendLabel} 선택됨
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
