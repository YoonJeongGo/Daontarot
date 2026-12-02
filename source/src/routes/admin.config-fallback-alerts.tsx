import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Download, Loader2, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { SlaTrendChart } from "@/components/sla-trend-chart";
import { PeriodComparisonCard } from "@/components/period-comparison";
import { MotionPerfMonitor } from "@/components/motion-perf-monitor";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";

export const Route = createFileRoute("/admin/config-fallback-alerts")({
  head: () => ({
    meta: [
      { title: "폴백 알림 기록 — 관리자" },
      {
        name: "description",
        content: "로그 설정 환경변수 폴백 알림을 상관관계 ID·원인·환경변수 키로 검색합니다.",
      },
      { property: "og:title", content: "폴백 알림 기록 — 관리자" },
      {
        property: "og:description",
        content: "설정 폴백 알림 이력을 검색하고 상세 JSON을 확인합니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: ConfigFallbackAlertsPage,
});

export type ConfigFallbackAlertRow = {
  id: string;
  correlation_id: string;
  scope: string;
  env_key: string;
  raw_value: string;
  reason: string;
  fallback_value: string;
  detail: unknown;
  channels_sent: string[];
  notify_skipped: string | null;
  notify_errors: unknown;
  created_at: string;
  status?: AlertStatus;
  status_note?: string | null;
  resolved_at?: string | null;
  updated_by?: string | null;
};

export type AlertStatus = "open" | "in_progress" | "resolved";

export type AlertStatusHistoryRow = {
  id: string;
  alert_id: string;
  from_status: string | null;
  to_status: string;
  note: string | null;
  changed_by: string | null;
  changed_at: string;
};

export const STATUS_LABEL: Record<AlertStatus, string> = {
  open: "미처리",
  in_progress: "처리 중",
  resolved: "해결됨",
};

/** 처리 상태 필터. "all"이면 모두 통과. */
export function filterByStatus(rows: ConfigFallbackAlertRow[], workStatus: AlertStatus | "all") {
  if (workStatus === "all") return rows;
  return rows.filter((r) => (r.status ?? "open") === workStatus);
}

export const UNASSIGNED = "__unassigned__";

/** 마지막 상태 변경 담당자 기준 필터. "all"이면 모두 통과. */
export function filterByHandler(rows: ConfigFallbackAlertRow[], handler: string) {
  if (handler === "all") return rows;
  if (handler === UNASSIGNED) return rows.filter((r) => !r.updated_by);
  return rows.filter((r) => r.updated_by === handler);
}

export type HandlerSummary = {
  handlerId: string;
  changes: number;
  inProgress: number;
  resolved: number;
  reopened: number;
  lastChangedAt: string | null;
};

/** 변경 이력을 담당자별 처리 현황으로 집계합니다. */
export function summarizeHandlers(history: AlertStatusHistoryRow[]): HandlerSummary[] {
  const map = new Map<string, HandlerSummary>();
  for (const h of history) {
    const id = h.changed_by ?? UNASSIGNED;
    const cur = map.get(id) ?? {
      handlerId: id,
      changes: 0,
      inProgress: 0,
      resolved: 0,
      reopened: 0,
      lastChangedAt: null,
    };
    cur.changes += 1;
    if (h.to_status === "in_progress") cur.inProgress += 1;
    else if (h.to_status === "resolved") cur.resolved += 1;
    else if (h.to_status === "open") cur.reopened += 1;
    if (!cur.lastChangedAt || h.changed_at > cur.lastChangedAt) cur.lastChangedAt = h.changed_at;
    map.set(id, cur);
  }
  return Array.from(map.values()).sort((a, b) => b.changes - a.changes);
}

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export type LeadTimeSummary = {
  handlerId: string;
  resolvedCount: number;
  avgLeadMs: number;
  medianLeadMs: number;
  slaMet: number;
  slaRate: number;
};

/** 밀리초 리드타임을 사람이 읽는 형식으로 변환합니다. */
export function formatLeadTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 ${m % 60}분`;
  return `${Math.floor(h / 24)}일 ${h % 24}시간`;
}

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
  // 알림별 최신 해결 이력만 사용
  const latestResolved = new Map<string, AlertStatusHistoryRow>();
  for (const h of history) {
    if (h.to_status !== "resolved") continue;
    const prev = latestResolved.get(h.alert_id);
    if (!prev || h.changed_at > prev.changed_at) latestResolved.set(h.alert_id, h);
  }

  const budget = slaHours * 3600_000;
  const buckets = new Map<string, number[]>();
  for (const h of latestResolved.values()) {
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

/** 상관관계 ID·원인·환경변수 키·입력값 전체 텍스트 검색. */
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
  const latestResolved = new Map<string, AlertStatusHistoryRow>();
  for (const h of history) {
    if (h.to_status !== "resolved") continue;
    const prev = latestResolved.get(h.alert_id);
    if (!prev || h.changed_at > prev.changed_at) latestResolved.set(h.alert_id, h);
  }

  const budget = slaHours * 3600_000;
  const map = new Map<string, SlaTrendPoint>();
  const fromTs = range?.from ? new Date(range.from).getTime() : null;
  const toTs = range?.to ? new Date(range.to).getTime() : null;
  for (const h of latestResolved.values()) {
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

/** 기간 비교용 지표. */
export type PeriodMetrics = {
  resolved: number;
  avgLeadMs: number;
  medianLeadMs: number;
  slaMet: number;
  slaRate: number;
};

export type PeriodComparison = {
  current: PeriodMetrics;
  previous: PeriodMetrics;
  currentRange: { from: string; to: string };
  previousRange: { from: string; to: string };
  delta: { resolved: number; avgLeadMs: number; slaRate: number };
};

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
  const latestResolved = new Map<string, AlertStatusHistoryRow>();
  for (const h of history) {
    if (h.to_status !== "resolved") continue;
    const prev = latestResolved.get(h.alert_id);
    if (!prev || h.changed_at > prev.changed_at) latestResolved.set(h.alert_id, h);
  }
  const fromTs = new Date(range.from).getTime();
  const toTs = new Date(range.to).getTime();
  const budget = slaHours * 3600_000;
  const leads: number[] = [];
  for (const h of latestResolved.values()) {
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

export function filterAlerts(
  rows: ConfigFallbackAlertRow[],
  query: string,
  envKey: string,
  status: "all" | "sent" | "skipped" | "failed",
) {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (envKey !== "all" && r.env_key !== envKey) return false;
    if (status === "sent" && r.channels_sent.length === 0) return false;
    if (status === "skipped" && !r.notify_skipped) return false;
    if (status === "failed" && !(Array.isArray(r.notify_errors) && r.notify_errors.length > 0))
      return false;
    if (!q) return true;
    return [r.correlation_id, r.reason, r.env_key, r.raw_value, r.fallback_value]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

function ConfigFallbackAlertsPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const access = useAdminAccess();
  const isAdmin = access.loading ? null : access.isAdmin;
  const canCreate = access.can("alerts.create");
  const canDelete = access.can("alerts.delete");
  const canChangeStatus = access.can("alerts.status_change");
  const canRevert = access.can("alerts.revert");
  const [rows, setRows] = useState<ConfigFallbackAlertRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [realtimeStatus, setRealtimeStatus] = useState("DISCONNECTED");
  const [realtimeEventCount, setRealtimeEventCount] = useState(0);
  const [lastRealtimeEventAt, setLastRealtimeEventAt] = useState<string | null>(null);
  const [envKey, setEnvKey] = useState("all");
  const [status, setStatus] = useState<"all" | "sent" | "skipped" | "failed">("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [workStatus, setWorkStatus] = useState<AlertStatus | "all">("all");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<Record<string, AlertStatusHistoryRow[]>>({});
  const [allHistory, setAllHistory] = useState<AlertStatusHistoryRow[]>([]);
  const [handlerNames, setHandlerNames] = useState<Record<string, string>>({});
  const [handler, setHandler] = useState<string>("all");
  const [slaHours, setSlaHours] = useState<number>(24);
  const [trendGranularity, setTrendGranularity] = useState<TrendGranularity>("week");
  const [trendPreset, setTrendPreset] = useState<TrendPreset>(30);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  useEffect(() => {
    if (!authLoading && !user) {
      navigate({ to: "/login", search: { redirectTo: "/admin/config-fallback-alerts" } });
    }
  }, [authLoading, user, navigate]);

  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    // 매 요청을 새로 보내고(HTTP 캐시 재사용 금지) 이전 응답은 무시한다.
    const { data, error } = await supabase
      .from("config_fallback_alerts")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(300)
      .abortSignal(AbortSignal.timeout(20_000));
    if (seq !== loadSeq.current) return;
    if (error) toast.error(safeActionError(error, "알림을 불러오지 못했습니다."));
    // 이전 렌더에 남아 있던 파생 캐시를 비우고 최신 데이터로만 교체한다.
    setRows((data ?? []) as ConfigFallbackAlertRow[]);

    const { data: hist } = await supabase
      .from("config_fallback_alert_status_history")
      .select("*")
      .order("changed_at", { ascending: false })
      .limit(1000);
    if (seq !== loadSeq.current) return;
    const histRows = (hist ?? []) as AlertStatusHistoryRow[];
    setAllHistory(histRows);
    setHistory({});

    const ids = Array.from(
      new Set(
        [
          ...histRows.map((h) => h.changed_by),
          ...((data ?? []) as ConfigFallbackAlertRow[]).map((r) => r.updated_by),
        ].filter(Boolean) as string[],
      ),
    );
    if (ids.length > 0) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("user_id, display_name, nickname")
        .in("user_id", ids);
      if (seq !== loadSeq.current) return;
      const names: Record<string, string> = {};
      for (const p of profs ?? []) {
        names[p.user_id] = p.display_name || p.nickname || p.user_id.slice(0, 8);
      }
      setHandlerNames(names);
    } else {
      setHandlerNames({});
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  // 탭 복귀/포커스 및 주기적 폴링으로 차트가 항상 최신 데이터를 반영하게 한다.
  useEffect(() => {
    if (!isAdmin) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [isAdmin, load]);

  // DB 변경(신규 폴백 알림·상태 이력)을 실시간으로 받아 즉시 다시 계산한다.
  useEffect(() => {
    if (!isAdmin) return;
    let queued: ReturnType<typeof setTimeout> | undefined;
    const scheduleReload = () => {
      setRealtimeEventCount((count) => count + 1);
      setLastRealtimeEventAt(new Date().toISOString());
      if (queued) clearTimeout(queued);
      queued = setTimeout(() => void load(), 200);
    };
    const channel = supabase
      .channel("admin-config-fallback-alerts")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "config_fallback_alerts" },
        scheduleReload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "config_fallback_alert_status_history",
        },
        scheduleReload,
      )
      .subscribe((status) => setRealtimeStatus(status));
    return () => {
      if (queued) clearTimeout(queued);
      setRealtimeStatus("DISCONNECTED");
      supabase.removeChannel(channel);
    };
  }, [isAdmin, load]);

  const envKeys = useMemo(() => Array.from(new Set(rows.map((r) => r.env_key))).sort(), [rows]);
  const filtered = useMemo(
    () =>
      filterByHandler(
        filterByStatus(filterAlerts(rows, query, envKey, status), workStatus),
        handler,
      ),
    [rows, query, envKey, status, workStatus, handler],
  );

  const handlerName = useCallback(
    (id: string) =>
      id === UNASSIGNED ? "담당자 없음" : (handlerNames[id] ?? `${id.slice(0, 8)}…`),
    [handlerNames],
  );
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
  const trendRange = useMemo<TrendRange>(
    () => resolveTrendRange(trendPreset, customFrom, customTo),
    [trendPreset, customFrom, customTo],
  );
  const slaTrend = useMemo(
    () => summarizeSlaTrend(rows, allHistory, slaHours, trendGranularity, trendRange),
    [rows, allHistory, slaHours, trendGranularity, trendRange],
  );
  const periodComparison = useMemo(
    () => comparePeriods(rows, allHistory, slaHours, trendRange),
    [rows, allHistory, slaHours, trendRange],
  );
  const handlerOptions = useMemo(
    () =>
      Array.from(new Set(rows.map((r) => r.updated_by).filter(Boolean) as string[])).sort((a, b) =>
        handlerName(a).localeCompare(handlerName(b)),
      ),
    [rows, handlerName],
  );

  // 알림 추가/삭제는 공개 운영 대시보드가 구독하는 동일 이벤트 스트림을 발생시킨다.
  const createAlert = async () => {
    setCreating(true);
    const correlationId = `manual_${Date.now().toString(36)}`;
    const { error } = await supabase.from("config_fallback_alerts").insert({
      correlation_id: correlationId,
      scope: "cleanup_alert_email_config",
      env_key: "CLEANUP_ALERT_LOG_LEVEL",
      raw_value: "",
      reason: "관리자가 수동으로 추가한 운영 알림",
      fallback_value: "debug",
      detail: { source: "admin_manual", correlationId },
      channels_sent: [],
      notify_errors: [],
      status: "open",
    });
    setCreating(false);
    if (error) {
      toast.error(safeActionError(error, "알림을 추가하지 못했습니다."));
      return;
    }
    toast.success("알림을 추가했습니다.");
    await load();
  };

  const deleteAlert = async (row: ConfigFallbackAlertRow) => {
    setDeletingId(row.id);
    const { error } = await supabase.from("config_fallback_alerts").delete().eq("id", row.id);
    setDeletingId(null);
    if (error) {
      toast.error(safeActionError(error, "알림을 삭제하지 못했습니다."));
      return;
    }
    setRows((prev) => prev.filter((r) => r.id !== row.id));
    setAllHistory((prev) => prev.filter((h) => h.alert_id !== row.id));
    toast.success("알림을 삭제했습니다.");
    await load();
  };

  const markStatus = async (row: ConfigFallbackAlertRow, next: AlertStatus) => {
    setSavingId(row.id);
    const note = notes[row.id]?.trim() || null;
    const { error } = await supabase
      .from("config_fallback_alerts")
      .update({ status: next, status_note: note })
      .eq("id", row.id);
    setSavingId(null);
    if (error) {
      toast.error(safeActionError(error, "상태를 변경하지 못했습니다."));
      return;
    }
    toast.success(`상태를 '${STATUS_LABEL[next]}'(으)로 변경했습니다.`);
    setRows((prev) =>
      prev.map((r) =>
        r.id === row.id
          ? {
              ...r,
              status: next,
              status_note: note,
              updated_by: user?.id ?? null,
              resolved_at: next === "resolved" ? new Date().toISOString() : null,
            }
          : r,
      ),
    );
    setAllHistory((prev) => [
      {
        id: `local-${Date.now()}`,
        alert_id: row.id,
        from_status: row.status ?? "open",
        to_status: next,
        note,
        changed_by: user?.id ?? null,
        changed_at: new Date().toISOString(),
      },
      ...prev,
    ]);
    if (historyOpen === row.id) void loadHistory(row.id);
  };

  const loadHistory = async (alertId: string) => {
    const { data, error } = await supabase
      .from("config_fallback_alert_status_history")
      .select("*")
      .eq("alert_id", alertId)
      .order("changed_at", { ascending: false });
    if (error) {
      toast.error(safeActionError(error, "이력을 불러오지 못했습니다."));
      return;
    }
    setHistory((prev) => ({ ...prev, [alertId]: (data ?? []) as AlertStatusHistoryRow[] }));
  };

  const toggleHistory = (alertId: string) => {
    if (historyOpen === alertId) {
      setHistoryOpen(null);
      return;
    }
    setHistoryOpen(alertId);
    if (!history[alertId]) void loadHistory(alertId);
  };

  const exportCsv = () => {
    const header = [
      "created_at",
      "correlation_id",
      "env_key",
      "raw_value",
      "reason",
      "fallback_value",
      "channels_sent",
      "notify_skipped",
      "notify_errors",
    ];
    const lines = [header.join(",")].concat(
      filtered.map((r) =>
        [
          r.created_at,
          r.correlation_id,
          r.env_key,
          r.raw_value,
          r.reason,
          r.fallback_value,
          r.channels_sent.join("|"),
          r.notify_skipped ?? "",
          r.notify_errors,
        ]
          .map(csvEscape)
          .join(","),
      ),
    );
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `config-fallback-alerts-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (authLoading || isAdmin === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="flex min-h-screen flex-col bg-background">
        <SiteHeader />
        <main className="container mx-auto flex-1 px-4 py-16">
          <h1 className="text-2xl font-semibold">접근 권한이 없습니다</h1>
          <p className="mt-2 text-muted-foreground">관리자만 볼 수 있는 페이지입니다.</p>
          <Button asChild variant="outline" className="mt-6">
            <Link to="/">홈으로</Link>
          </Button>
        </main>
        <SiteFooter />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <SiteHeader />
      <main
        data-testid="admin-config-fallback-page"
        data-row-count={rows.length}
        data-loading={loading ? "true" : "false"}
        data-realtime-status={realtimeStatus}
        data-realtime-event-count={realtimeEventCount}
        data-last-realtime-event-at={lastRealtimeEventAt ?? ""}
        className="container mx-auto flex-1 px-4 py-10"
      >
        <Button asChild variant="ghost" size="sm" className="mb-4 -ml-2">
          <Link to="/admin">
            <ChevronLeft className="mr-1 h-4 w-4" /> 관리자 홈
          </Link>
        </Button>

        <header className="mb-6">
          <h1 className="text-2xl font-semibold">폴백 알림 기록</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            로그 설정 환경변수가 잘못되어 폴백이 적용된 알림 이력입니다. 상관관계 ID, 원인, 환경변수
            키로 검색할 수 있습니다.
          </p>
        </header>

        <section className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="상관관계 ID 또는 원인 검색"
              aria-label="폴백 알림 검색"
              className="pl-9"
            />
          </div>
          <Select value={envKey} onValueChange={setEnvKey}>
            <SelectTrigger className="w-[260px]" aria-label="환경변수 키 필터">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">모든 환경변수</SelectItem>
              {envKeys.map((k) => (
                <SelectItem key={k} value={k}>
                  {k}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger className="w-[160px]" aria-label="발송 상태 필터">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체 상태</SelectItem>
              <SelectItem value="sent">발송됨</SelectItem>
              <SelectItem value="skipped">건너뜀</SelectItem>
              <SelectItem value="failed">발송 실패</SelectItem>
            </SelectContent>
          </Select>
          <Select value={workStatus} onValueChange={(v) => setWorkStatus(v as AlertStatus | "all")}>
            <SelectTrigger className="w-[160px]" aria-label="처리 상태 필터">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체 처리 상태</SelectItem>
              <SelectItem value="open">미처리</SelectItem>
              <SelectItem value="in_progress">처리 중</SelectItem>
              <SelectItem value="resolved">해결됨</SelectItem>
            </SelectContent>
          </Select>
          <Select value={handler} onValueChange={setHandler}>
            <SelectTrigger className="w-[200px]" aria-label="담당자 필터">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체 담당자</SelectItem>
              <SelectItem value={UNASSIGNED}>담당자 없음</SelectItem>
              {handlerOptions.map((id) => (
                <SelectItem key={id} value={id}>
                  {handlerName(id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            onClick={() => void createAlert()}
            disabled={creating || !canCreate}
            title={canCreate ? undefined : "알림 생성 권한이 없습니다"}
            data-testid="admin-create-alert"
          >
            {creating ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Plus className="mr-2 h-4 w-4" />
            )}
            알림 추가
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/operators">운영자 계정 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/alert-history">알림 이력</Link>
          </Button>
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            새로고침
          </Button>
          <Button variant="outline" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download className="mr-2 h-4 w-4" /> CSV
          </Button>
        </section>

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
              전체 해결 {overallLead.total}건 · 평균 리드타임 {formatLeadTime(overallLead.avg)} ·
              SLA 준수 {overallLead.met}건 ({Math.round(overallLead.rate * 100)}%)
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
            onGranularityChange={setTrendGranularity}
            preset={trendPreset}
            onPresetChange={setTrendPreset}
            customFrom={customFrom}
            customTo={customTo}
            onCustomFromChange={setCustomFrom}
            onCustomToChange={setCustomTo}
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
          <MotionPerfMonitor
            rowCount={rows.length}
            statusChangeCount={allHistory.length}
            realtimeStatus={realtimeStatus}
            realtimeEventCount={realtimeEventCount}
            lastRealtimeEventAt={lastRealtimeEventAt}
            loading={loading}
          />
        </section>

        <p className="mb-3 text-sm text-muted-foreground">
          {filtered.length}건 표시 (전체 {rows.length}건)
        </p>

        <ul className="space-y-3">
          {filtered.map((r) => (
            <li key={r.id} className="rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono text-xs">
                  {r.correlation_id}
                </Badge>
                <Badge variant="secondary">{r.env_key}</Badge>
                {r.channels_sent.map((c) => (
                  <Badge key={c} className="bg-emerald-500/15 text-emerald-400">
                    {c} 발송
                  </Badge>
                ))}
                {r.notify_skipped && (
                  <Badge className="bg-amber-500/15 text-amber-400">
                    건너뜀: {r.notify_skipped}
                  </Badge>
                )}
                {Array.isArray(r.notify_errors) && r.notify_errors.length > 0 && (
                  <Badge className="bg-destructive/15 text-destructive">발송 실패</Badge>
                )}
                <Badge
                  variant="outline"
                  className={
                    (r.status ?? "open") === "resolved"
                      ? "border-emerald-500/40 text-emerald-400"
                      : (r.status ?? "open") === "in_progress"
                        ? "border-amber-500/40 text-amber-400"
                        : "border-border text-muted-foreground"
                  }
                >
                  {STATUS_LABEL[(r.status ?? "open") as AlertStatus]}
                </Badge>
                {r.updated_by && (
                  <Badge variant="secondary" className="text-xs">
                    담당 {handlerName(r.updated_by)}
                  </Badge>
                )}
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(r.created_at).toLocaleString("ko-KR")}
                </span>
              </div>
              <p className="mt-2 text-sm">
                <span className="text-muted-foreground">원인:</span> {r.reason}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                입력값 <code className="font-mono">{r.raw_value || "(빈 값)"}</code> → 폴백{" "}
                <code className="font-mono">{r.fallback_value}</code>
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Input
                  value={notes[r.id] ?? r.status_note ?? ""}
                  onChange={(e) => setNotes((p) => ({ ...p, [r.id]: e.target.value }))}
                  placeholder="처리 메모 (선택)"
                  aria-label={`${r.correlation_id} 처리 메모`}
                  className="h-9 min-w-[200px] flex-1"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    savingId === r.id ||
                    (r.status ?? "open") === "in_progress" ||
                    !canChangeStatus ||
                    (r.status === "resolved" && !canRevert)
                  }
                  title={canChangeStatus ? undefined : "상태 변경 권한이 없습니다"}
                  onClick={() => void markStatus(r, "in_progress")}
                >
                  처리 중으로
                </Button>
                <Button
                  size="sm"
                  disabled={savingId === r.id || r.status === "resolved" || !canChangeStatus}
                  title={canChangeStatus ? undefined : "상태 변경 권한이 없습니다"}
                  onClick={() => void markStatus(r, "resolved")}
                >
                  해결됨으로
                </Button>
                {(r.status ?? "open") !== "open" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={savingId === r.id || !canRevert || !canChangeStatus}
                    title={canRevert ? undefined : "상태 되돌리기 권한이 없습니다"}
                    onClick={() => void markStatus(r, "open")}
                  >
                    미처리로 되돌리기
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => toggleHistory(r.id)}
                  aria-expanded={historyOpen === r.id}
                >
                  변경 이력
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={deletingId === r.id || !canDelete}
                  title={canDelete ? undefined : "알림 삭제 권한이 없습니다"}
                  data-testid={`admin-delete-alert-${r.id}`}
                  onClick={() => {
                    if (window.confirm("이 알림을 삭제할까요? 변경 이력도 함께 삭제됩니다.")) {
                      void deleteAlert(r);
                    }
                  }}
                >
                  {deletingId === r.id ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="mr-1 h-4 w-4" />
                  )}
                  삭제
                </Button>
              </div>
              {historyOpen === r.id && (
                <ul className="mt-2 space-y-1 rounded-md border border-border/60 p-3 text-xs">
                  {(history[r.id] ?? []).map((h) => (
                    <li key={h.id} className="flex flex-wrap gap-2 text-muted-foreground">
                      <span>{new Date(h.changed_at).toLocaleString("ko-KR")}</span>
                      <span className="text-foreground">
                        {h.from_status ? STATUS_LABEL[h.from_status as AlertStatus] : "—"} →{" "}
                        {STATUS_LABEL[h.to_status as AlertStatus] ?? h.to_status}
                      </span>
                      {h.note && <span>메모: {h.note}</span>}
                    </li>
                  ))}
                  {(history[r.id] ?? []).length === 0 && (
                    <li className="text-muted-foreground">변경 이력이 없습니다.</li>
                  )}
                </ul>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="mt-2 -ml-2"
                onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                aria-expanded={expanded === r.id}
              >
                {expanded === r.id ? "상세 숨기기" : "상세 JSON 보기"}
              </Button>
              {expanded === r.id && (
                <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">
                  {JSON.stringify(r.detail, null, 2)}
                </pre>
              )}
            </li>
          ))}
          {filtered.length === 0 && !loading && (
            <li className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
              조건에 맞는 폴백 알림 기록이 없습니다.
            </li>
          )}
        </ul>
      </main>
      <SiteFooter />
    </div>
  );
}
