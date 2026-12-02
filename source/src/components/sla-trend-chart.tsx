import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/utils";
import type {
  SlaTrendPoint,
  TrendGranularity,
  TrendPreset,
} from "@/routes/admin.config-fallback-alerts";

const HANDLER_COLORS = [
  "hsl(var(--primary))",
  "hsl(160 60% 45%)",
  "hsl(35 90% 55%)",
  "hsl(280 60% 60%)",
  "hsl(200 70% 55%)",
];

export function SlaTrendChart({
  points,
  granularity,
  onGranularityChange,
  preset,
  onPresetChange,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  slaHours,
  handlerName,
  selectedHandler,
  onSelectHandler,
}: {
  points: SlaTrendPoint[];
  granularity: TrendGranularity;
  onGranularityChange: (g: TrendGranularity) => void;
  preset: TrendPreset;
  onPresetChange: (p: TrendPreset) => void;
  customFrom: string;
  customTo: string;
  onCustomFromChange: (v: string) => void;
  onCustomToChange: (v: string) => void;
  slaHours: number;
  handlerName: (id: string) => string;
  selectedHandler?: string;
  onSelectHandler?: (id: string) => void;
}) {
  const [showHandlers, setShowHandlers] = useState(true);

  const { data, handlers } = useMemo(() => {
    const totals = new Map<string, number>();
    for (const p of points) {
      for (const [id, v] of Object.entries(p.byHandler)) {
        totals.set(id, (totals.get(id) ?? 0) + v.total);
      }
    }
    const handlers = Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id]) => id);

    const data = points.map((p) => {
      const row: Record<string, unknown> = {
        bucket: p.bucket,
        전체: Math.round(p.rate * 100),
        건수: p.total,
      };
      for (const id of handlers) {
        const v = p.byHandler[id];
        row[handlerName(id)] = v ? Math.round(v.rate * 100) : null;
      }
      return row;
    });
    return { data, handlers };
  }, [points, handlerName]);

  const rangeControls = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {([7, 30, 90, "all"] as TrendPreset[]).map((p) => (
        <button
          key={String(p)}
          type="button"
          onClick={() => onPresetChange(p)}
          className={cn(
            "rounded-md border px-2.5 py-1 text-xs transition-colors",
            preset === p
              ? "border-primary/50 bg-primary/15 text-primary"
              : "border-border bg-background/50 text-muted-foreground hover:text-foreground",
          )}
          aria-pressed={preset === p}
        >
          {p === "all" ? "전체" : `최근 ${p}일`}
        </button>
      ))}
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="date"
          value={customFrom}
          aria-label="추세 시작일"
          onChange={(e) => {
            onCustomFromChange(e.target.value);
            onPresetChange("custom");
          }}
          className="rounded-md border border-border bg-background/50 px-2 py-1 text-xs"
        />
        <span className="text-xs text-muted-foreground">~</span>
        <input
          type="date"
          value={customTo}
          aria-label="추세 종료일"
          onChange={(e) => {
            onCustomToChange(e.target.value);
            onPresetChange("custom");
          }}
          className="rounded-md border border-border bg-background/50 px-2 py-1 text-xs"
        />
        {preset === "custom" && (
          <button
            type="button"
            onClick={() => {
              onCustomFromChange("");
              onCustomToChange("");
              onPresetChange("all");
            }}
            className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            초기화
          </button>
        )}
      </div>
    </div>
  );

  if (points.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-card p-4">
        {rangeControls}
        <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
          선택한 기간에 해결 처리된 알림이 없어 SLA 추세를 표시할 수 없습니다.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      {rangeControls}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          {(["week", "month"] as TrendGranularity[]).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => onGranularityChange(g)}
              className={cn(
                "rounded-md border px-2.5 py-1 text-xs transition-colors",
                granularity === g
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-border bg-background/50 text-muted-foreground hover:text-foreground",
              )}
              aria-pressed={granularity === g}
            >
              {g === "week" ? "주간" : "월간"}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={showHandlers}
            onChange={(e) => setShowHandlers(e.target.checked)}
            className="accent-primary"
          />
          담당자별 선 표시
        </label>
      </div>

      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={data}
            margin={{ top: 8, right: 8, bottom: 0, left: -16 }}
            onClick={(state) => {
              const name = state?.activePayload?.[0]?.dataKey;
              if (!onSelectHandler || !name || name === "전체") return;
              const id = handlers.find((h) => handlerName(h) === name);
              if (id) onSelectHandler(selectedHandler === id ? "all" : id);
            }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} />
            <XAxis dataKey="bucket" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
            <YAxis
              domain={[0, 100]}
              unit="%"
              tick={{ fontSize: 11 }}
              stroke="hsl(var(--muted-foreground))"
            />
            <Tooltip
              formatter={(v, n) => (n === "건수" ? [`${v}건`, n] : [`${v}%`, n])}
              contentStyle={{
                background: "hsl(var(--card))",
                border: "1px solid hsl(var(--border))",
                borderRadius: 8,
                fontSize: 12,
              }}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <ReferenceLine
              y={90}
              stroke="hsl(var(--muted-foreground))"
              strokeDasharray="4 4"
              label={{ value: "목표 90%", fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
            />
            <Line
              type="monotone"
              dataKey="전체"
              stroke="hsl(var(--foreground))"
              strokeWidth={2.5}
              dot={{ r: 3 }}
            />
            {showHandlers &&
              handlers.map((id, i) => (
                <Line
                  key={id}
                  type="monotone"
                  dataKey={handlerName(id)}
                  stroke={HANDLER_COLORS[i % HANDLER_COLORS.length]}
                  strokeWidth={selectedHandler === id ? 3 : 1.5}
                  strokeOpacity={
                    !selectedHandler || selectedHandler === "all" || selectedHandler === id
                      ? 1
                      : 0.3
                  }
                  dot={{ r: 2 }}
                  connectNulls
                />
              ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        SLA {slaHours}시간 기준 · 해결 시점 기준 {granularity === "week" ? "주간" : "월간"} 집계 ·
        기간{" "}
        {preset === "all"
          ? "전체"
          : preset === "custom"
            ? `${customFrom || "처음"} ~ ${customTo || "현재"}`
            : `최근 ${preset}일`}
      </p>
    </div>
  );
}
