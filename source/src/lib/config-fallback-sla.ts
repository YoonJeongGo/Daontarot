import {
  UNASSIGNED,
  type AlertStatusHistoryRow,
  type ConfigFallbackAlertRow,
} from "@/lib/config-fallback-alerts";
import type { PeriodComparison, PeriodMetrics } from "@/lib/alert-period-metrics";

function latestResolutions(history: AlertStatusHistoryRow[]) {
  // 알림별 최신 해결 이력만 사용
  const latestResolved = new Map<string, AlertStatusHistoryRow>();
  for (const h of history) {
    if (h.to_status !== "resolved") continue;
    const prev = latestResolved.get(h.alert_id);
    if (!prev || h.changed_at > prev.changed_at) latestResolved.set(h.alert_id, h);
  }
  return latestResolved.values();
}

export type LeadTimeSummary = {
  handlerId: string;
  resolvedCount: number;
  avgLeadMs: number;
  medianLeadMs: number;
  slaMet: number;
  slaRate: number;
};

/**
 * 알림 발생(created_at)부터 해결 처리까지의 리드타임을 담당자별로 집계하고
 * SLA(시간) 기준 준수율을 계산합니다.
 */
export function summarizeLeadTimes(
  rows: ConfigFallbackAlertRow[],
  history: AlertStatusHistoryRow[],
  slaHours: number,
): LeadTimeSummary[] {
  const createdAt = new Map(rows.map((r) => [r.id, r.created_at]));

  const budget = slaHours * 3600_000;
  const buckets = new Map<string, number[]>();
  for (const h of latestResolutions(history)) {
    const created = createdAt.get(h.alert_id);
    if (!created) continue;
    const lead = new Date(h.changed_at).getTime() - new Date(created).getTime();
    if (!Number.isFinite(lead) || lead < 0) continue;
    const id = h.changed_by ?? UNASSIGNED;
    const arr = buckets.get(id) ?? [];
    arr.push(lead);
    buckets.set(id, arr);
  }

  const out: LeadTimeSummary[] = [];
  for (const [handlerId, leads] of buckets) {
    const sorted = [...leads].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
    const slaMet = sorted.filter((l) => l <= budget).length;
    out.push({
      handlerId,
      resolvedCount: sorted.length,
      avgLeadMs: sorted.reduce((a, b) => a + b, 0) / sorted.length,
      medianLeadMs: median,
      slaMet,
      slaRate: slaMet / sorted.length,
    });
  }
  return out.sort((a, b) => b.resolvedCount - a.resolvedCount);
}

export type TrendGranularity = "week" | "month";

export type SlaTrendPoint = {
  bucket: string;
  total: number;
  met: number;
  rate: number;
  byHandler: Record<string, { total: number; met: number; rate: number }>;
};

/** 추세 집계에 적용할 해결 시점 기준 기간(ISO 문자열, 경계 포함). */
export type TrendRange = { from?: string | null; to?: string | null };

/** 추세 기간 프리셋. custom이면 직접 입력한 날짜를 사용합니다. */
export type TrendPreset = 7 | 30 | 90 | "all" | "custom";

/** 프리셋/직접 입력값을 실제 집계 기간으로 변환합니다. */
export function resolveTrendRange(
  preset: TrendPreset,
  from?: string,
  to?: string,
  now: number = Date.now(),
): TrendRange {
  if (preset === "all") return {};
  if (preset === "custom") {
    return {
      from: from ? new Date(`${from}T00:00:00.000Z`).toISOString() : null,
      to: to ? new Date(`${to}T23:59:59.999Z`).toISOString() : null,
    };
  }
  return { from: new Date(now - preset * 86400000).toISOString(), to: null };
}

/** ISO 주(월요일 시작) 키: "2026-W07". */
export function isoWeekKey(iso: string): string {
  const d = new Date(iso);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** 월 키: "2026-02". */
export function monthKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * 해결 시점 기준으로 주간/월간 SLA 준수율 추세를 집계합니다.
 * 각 구간은 전체 준수율과 담당자별 준수율을 함께 담습니다.
 */
export function summarizeSlaTrend(
  rows: ConfigFallbackAlertRow[],
  history: AlertStatusHistoryRow[],
  slaHours: number,
  granularity: TrendGranularity,
  range?: TrendRange,
): SlaTrendPoint[] {
  const createdAt = new Map(rows.map((r) => [r.id, r.created_at]));

  const budget = slaHours * 3600_000;
  const map = new Map<string, SlaTrendPoint>();
  const fromTs = range?.from ? new Date(range.from).getTime() : null;
  const toTs = range?.to ? new Date(range.to).getTime() : null;
  for (const h of latestResolutions(history)) {
    const created = createdAt.get(h.alert_id);
    if (!created) continue;
    const resolvedTs = new Date(h.changed_at).getTime();
    if (fromTs !== null && Number.isFinite(fromTs) && resolvedTs < fromTs) continue;
    if (toTs !== null && Number.isFinite(toTs) && resolvedTs > toTs) continue;
    const lead = new Date(h.changed_at).getTime() - new Date(created).getTime();
    if (!Number.isFinite(lead) || lead < 0) continue;
    const bucket = granularity === "week" ? isoWeekKey(h.changed_at) : monthKey(h.changed_at);
    const point = map.get(bucket) ?? { bucket, total: 0, met: 0, rate: 0, byHandler: {} };
    const ok = lead <= budget;
    point.total += 1;
    if (ok) point.met += 1;
    point.rate = point.met / point.total;
    const id = h.changed_by ?? UNASSIGNED;
    const cur = point.byHandler[id] ?? { total: 0, met: 0, rate: 0 };
    cur.total += 1;
    if (ok) cur.met += 1;
    cur.rate = cur.met / cur.total;
    point.byHandler[id] = cur;
    map.set(bucket, point);
  }
  return Array.from(map.values()).sort((a, b) => a.bucket.localeCompare(b.bucket));
}

const EMPTY_METRICS: PeriodMetrics = {
  resolved: 0,
  avgLeadMs: 0,
  medianLeadMs: 0,
  slaMet: 0,
  slaRate: 0,
};

/** 선택 기간의 직전 동일 길이 기간을 계산합니다. */
export function previousPeriod(
  range: TrendRange,
  now: number = Date.now(),
): { current: { from: string; to: string }; previous: { from: string; to: string } } | null {
  const fromTs = range.from ? new Date(range.from).getTime() : NaN;
  if (!Number.isFinite(fromTs)) return null;
  const toTs = range.to ? new Date(range.to).getTime() : now;
  if (!Number.isFinite(toTs) || toTs <= fromTs) return null;
  const span = toTs - fromTs;
  return {
    current: { from: new Date(fromTs).toISOString(), to: new Date(toTs).toISOString() },
    previous: {
      from: new Date(fromTs - span).toISOString(),
      to: new Date(fromTs - 1).toISOString(),
    },
  };
}

/** 해결 시점이 기간 내인 알림들의 리드타임/SLA 지표를 계산합니다. */
export function summarizePeriod(
  rows: ConfigFallbackAlertRow[],
  history: AlertStatusHistoryRow[],
  slaHours: number,
  range: { from: string; to: string },
): PeriodMetrics {
  const createdAt = new Map(rows.map((r) => [r.id, r.created_at]));
  const fromTs = new Date(range.from).getTime();
  const toTs = new Date(range.to).getTime();
  const budget = slaHours * 3600_000;
  const leads: number[] = [];
  for (const h of latestResolutions(history)) {
    const created = createdAt.get(h.alert_id);
    if (!created) continue;
    const resolvedTs = new Date(h.changed_at).getTime();
    if (!Number.isFinite(resolvedTs) || resolvedTs < fromTs || resolvedTs > toTs) continue;
    const lead = resolvedTs - new Date(created).getTime();
    if (!Number.isFinite(lead) || lead < 0) continue;
    leads.push(lead);
  }
  if (leads.length === 0) return { ...EMPTY_METRICS };
  const sorted = leads.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
  const slaMet = sorted.filter((l) => l <= budget).length;
  return {
    resolved: sorted.length,
    avgLeadMs: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    medianLeadMs: median,
    slaMet,
    slaRate: slaMet / sorted.length,
  };
}

/** 최근 기간과 직전 동일 길이 기간을 비교합니다. */
export function comparePeriods(
  rows: ConfigFallbackAlertRow[],
  history: AlertStatusHistoryRow[],
  slaHours: number,
  range: TrendRange,
  now: number = Date.now(),
): PeriodComparison | null {
  const periods = previousPeriod(range, now);
  if (!periods) return null;
  const current = summarizePeriod(rows, history, slaHours, periods.current);
  const previous = summarizePeriod(rows, history, slaHours, periods.previous);
  return {
    current,
    previous,
    currentRange: periods.current,
    previousRange: periods.previous,
    delta: {
      resolved: current.resolved - previous.resolved,
      avgLeadMs: current.avgLeadMs - previous.avgLeadMs,
      slaRate: current.slaRate - previous.slaRate,
    },
  };
}
