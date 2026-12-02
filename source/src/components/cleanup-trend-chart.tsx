import { useMemo, useState } from "react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/utils";
import type { CleanupLogRow } from "@/routes/admin.payment-webhook-events";

type Period = 7 | 30 | "all";

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function summarize(logs: CleanupLogRow[], days: Period) {
  const cutoff = days === "all" ? 0 : Date.now() - days * 24 * 60 * 60 * 1000;
  const filtered = logs.filter((l) => new Date(l.created_at).getTime() >= cutoff);
  const deleted = filtered.reduce((sum, l) => sum + l.deleted_processed + l.deleted_failed, 0);
  const duration = filtered.reduce((sum, l) => sum + l.duration_ms, 0);
  return { count: filtered.length, deleted, duration };
}

export function CleanupTrendChart({
  logs,
  selectedId,
  onSelect,
}: {
  logs: CleanupLogRow[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  const [period, setPeriod] = useState<Period>(7);

  const { chartData, summary } = useMemo(() => {
    const sorted = [...logs].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    const chartData = sorted.slice(-30).map((l) => ({
      id: l.id,
      label: new Date(l.created_at).toLocaleDateString("ko-KR", {
        month: "2-digit",
        day: "2-digit",
      }),
      성공삭제: l.deleted_processed,
      실패삭제: l.deleted_failed,
      "소요(ms)": l.duration_ms,
    }));
    return { chartData, summary: summarize(sorted, period) };
  }, [logs, period]);

  if (chartData.length === 0) {
    return (
      <p className="text-xs text-muted-foreground py-6 text-center">
        표시할 정리 실행 기록이 없습니다.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {([7, 30, "all"] as Period[]).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setPeriod(d)}
              className={cn(
                "px-2.5 py-1 rounded-md text-xs border transition-colors",
                period === d
                  ? "bg-primary/15 border-primary/50 text-primary"
                  : "bg-background/50 border-border/60 text-muted-foreground hover:text-foreground",
              )}
            >
              {d === "all" ? "전체" : `최근 ${d}일`}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">삭제 건수</span>
            <div className="font-semibold">{summary.deleted.toLocaleString("ko-KR")}건</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">총 소요 시간</span>
            <div className="font-semibold">{formatDuration(summary.duration)}</div>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">실행 횟수</span>
            <div className="font-semibold">{summary.count}회</div>
          </div>
        </div>
      </div>

      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={chartData}
            margin={{ top: 8, right: 8, bottom: 0, left: -16 }}
            onClick={(state) => {
              const id = state?.activePayload?.[0]?.payload?.id;
              if (id && onSelect) onSelect(id);
            }}
            style={{ cursor: onSelect ? "pointer" : undefined }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} />
            <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
            <YAxis yAxisId="left" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
            <YAxis
              yAxisId="right"
              orientation="right"
              tick={{ fontSize: 11 }}
              stroke="hsl(var(--muted-foreground))"
            />
            <Tooltip
              contentStyle={{
                background: "hsl(var(--card))",
                border: "1px solid hsl(var(--border))",
                borderRadius: 8,
                fontSize: 12,
              }}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar yAxisId="left" dataKey="성공삭제" radius={[3, 3, 0, 0]}>
              {chartData.map((d) => (
                <Cell
                  key={d.id}
                  fill="hsl(var(--primary))"
                  fillOpacity={!selectedId || selectedId === d.id ? 1 : 0.35}
                />
              ))}
            </Bar>
            <Bar yAxisId="left" dataKey="실패삭제" radius={[3, 3, 0, 0]}>
              {chartData.map((d) => (
                <Cell
                  key={d.id}
                  fill="hsl(var(--destructive))"
                  fillOpacity={!selectedId || selectedId === d.id ? 1 : 0.35}
                />
              ))}
            </Bar>
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="소요(ms)"
              stroke="hsl(var(--muted-foreground))"
              strokeWidth={2}
              dot={{ r: 2 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
