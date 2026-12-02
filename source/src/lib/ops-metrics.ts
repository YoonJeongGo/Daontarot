/**
 * 운영 대시보드 집계 로직 (순수 함수).
 * 데이터 조회는 로그인 사용자의 권한(RLS)으로 클라이언트에서 수행하고,
 * 이 모듈은 조회 결과를 지표로 환산하는 역할만 담당한다.
 */
export type OpsAlertStatus = "open" | "in_progress" | "resolved";

export const OPS_RANGE_HOURS = [1, 24, 168] as const;
export const ALL_OPS_STATUSES: OpsAlertStatus[] = ["open", "in_progress", "resolved"];

export type OpsAlertRow = { id: string; status: string; created_at: string };
export type OpsHistoryRow = { id: string; to_status: string; changed_at: string };

export type OpsMetrics = {
  fetchedAt: string;
  rangeHours: number;
  statuses: OpsAlertStatus[];
  alertCount: number;
  statusChangeCount: number;
  openCount: number;
  inProgressCount: number;
  resolvedCount: number;
  lastAlertAt: string | null;
  lastStatusChangeAt: string | null;
  recent: { id: string; status: string; createdAt: string }[];
  daily: { date: string; alerts: number; statusChanges: number }[];
};

export function buildOpsMetrics(
  alertRows: OpsAlertRow[],
  historyRows: OpsHistoryRow[],
  rangeHours: number,
  statuses: OpsAlertStatus[],
): OpsMetrics {
  const buckets = new Map<string, { alerts: number; statusChanges: number }>();
  const bump = (iso: string, key: "alerts" | "statusChanges") => {
    const day = rangeHours <= 24 ? iso.slice(0, 13) : iso.slice(0, 10);
    const cur = buckets.get(day) ?? { alerts: 0, statusChanges: 0 };
    cur[key] += 1;
    buckets.set(day, cur);
  };
  for (const r of alertRows) bump(r.created_at, "alerts");
  for (const h of historyRows) bump(h.changed_at, "statusChanges");

  return {
    fetchedAt: new Date().toISOString(),
    rangeHours,
    statuses,
    alertCount: alertRows.length,
    statusChangeCount: historyRows.length,
    openCount: alertRows.filter((r) => r.status === "open").length,
    inProgressCount: alertRows.filter((r) => r.status === "in_progress").length,
    resolvedCount: alertRows.filter((r) => r.status === "resolved").length,
    lastAlertAt: alertRows[0]?.created_at ?? null,
    lastStatusChangeAt: historyRows[0]?.changed_at ?? null,
    recent: alertRows.slice(0, 20).map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.created_at,
    })),
    daily: Array.from(buckets.entries())
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([date, v]) => ({ date, ...v })),
  };
}

/** 변경 이력 타임라인 항목 */
export type OpsTimelineKind =
  | "created"
  | "status_change"
  | "revert"
  | "deleted"
  | "booking_created"
  | "booking_pending_payment"
  | "booking_paid"
  | "booking_due_soon"
  | "booking_overdue"
  | "booking_auto_cancelled";

export type OpsTimelineItem = {
  key: string;
  kind: OpsTimelineKind;
  at: string;
  alertId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
};

const STATUS_RANK: Record<string, number> = { open: 1, in_progress: 2, resolved: 3 };

export type OpsHistoryDetailRow = {
  id: string;
  alert_id: string;
  from_status: string | null;
  to_status: string;
  note: string | null;
  changed_at: string;
};

export type OpsEventRow = { id: string; event_type: string; occurred_at: string };

/**
 * 알림 생성 / 상태 변경 / 상태 역전환 / 삭제를 하나의 시간순 타임라인으로 합친다.
 * 삭제는 알림 행이 사라지므로 ops_dashboard_events 스트림에서 가져온다.
 */
export function buildOpsTimeline(
  alertRows: OpsAlertRow[],
  historyRows: OpsHistoryDetailRow[],
  eventRows: OpsEventRow[],
  limit = 50,
): OpsTimelineItem[] {
  const items: OpsTimelineItem[] = [];

  for (const a of alertRows) {
    items.push({
      key: `a:${a.id}`,
      kind: "created",
      at: a.created_at,
      alertId: a.id,
      fromStatus: null,
      toStatus: a.status,
      note: null,
    });
  }

  for (const h of historyRows) {
    const prev = h.from_status ? (STATUS_RANK[h.from_status] ?? 0) : 0;
    const next = STATUS_RANK[h.to_status] ?? 0;
    items.push({
      key: `h:${h.id}`,
      kind: prev > 0 && next < prev ? "revert" : "status_change",
      at: h.changed_at,
      alertId: h.alert_id,
      fromStatus: h.from_status,
      toStatus: h.to_status,
      note: h.note,
    });
  }

  const EVENT_KIND: Record<string, { kind: OpsTimelineKind; note: string | null }> = {
    alert_deleted: { kind: "deleted", note: null },
    booking_created: { kind: "booking_created", note: "새 예약이 접수되었습니다" },
    booking_pending_payment: {
      kind: "booking_pending_payment",
      note: "입금 대기로 전환된 예약이 있습니다",
    },
    booking_paid: { kind: "booking_paid", note: "결제가 완료된 상담 일정이 있습니다" },
    booking_due_soon: {
      kind: "booking_due_soon",
      note: "입금 기한이 임박한 예약이 있습니다",
    },
    booking_overdue: {
      kind: "booking_overdue",
      note: "입금 기한이 지난 예약이 있습니다",
    },
    booking_auto_cancelled: {
      kind: "booking_auto_cancelled",
      note: "입금 기한 경과로 자동 취소된 예약이 있습니다",
    },
  };

  for (const e of eventRows) {
    const mapped = EVENT_KIND[e.event_type];
    if (!mapped) continue;
    items.push({
      key: `e:${e.id}`,
      kind: mapped.kind,
      at: e.occurred_at,
      alertId: null,
      fromStatus: null,
      toStatus: null,
      note: mapped.note,
    });
  }

  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}
