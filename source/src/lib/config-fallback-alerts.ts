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

/** 상관관계 ID·원인·환경변수 키·입력값 전체 텍스트 검색. */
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

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildAlertCsv(filtered: ConfigFallbackAlertRow[]) {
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
  return lines.join("\n");
}
