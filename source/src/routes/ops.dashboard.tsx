import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2 } from "lucide-react";
import { MotionPerfMonitor } from "@/components/motion-perf-monitor";
import { OpsBookingStats } from "@/components/ops-booking-stats";
import { OpsOverdueBookings } from "@/components/ops-overdue-bookings";
import { OpsBookingAlerts } from "@/components/ops-booking-alerts";
import { UnpaidAgingChart } from "@/components/unpaid-aging-chart";
import {
  ALL_OPS_STATUSES,
  OPS_RANGE_HOURS,
  buildOpsMetrics,
  buildOpsTimeline,
  type OpsAlertRow,
  type OpsAlertStatus,
  type OpsEventRow,
  type OpsHistoryDetailRow,
  type OpsHistoryRow,
  type OpsMetrics,
  type OpsTimelineItem,
} from "@/lib/ops-metrics";

import { useAdminAccess } from "@/hooks/use-admin-access";
import { useAccessAudit } from "@/hooks/use-access-audit";
import { AccessDeniedNotice } from "@/components/access-denied-notice";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/ops/dashboard")({
  ssr: false,
  component: OpsDashboardPage,
  head: () => ({
    meta: [
      { title: "운영 대시보드 — 실시간 알림·변경·성능 | 다온신타로" },
      {
        name: "description",
        content:
          "운영자 로그인 후 운영 알림과 상태 변경을 기간·상태별로 확인하고 실시간 갱신 지연과 성능을 모니터링합니다.",
      },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "운영 대시보드 — 실시간 알림·변경·성능" },
      {
        property: "og:description",
        content: "운영 알림, 상태 변경, 갱신 지연과 렌더 성능을 한 화면에서 확인합니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const POLL_MS = 3000;
const RANGE_LABELS: Record<number, string> = {
  1: "최근 1시간",
  24: "최근 24시간",
  168: "최근 7일",
};
const STATUS_LABELS: Record<OpsAlertStatus, string> = {
  open: "미처리",
  in_progress: "처리 중",
  resolved: "완료",
};
const TIMELINE_LABELS: Record<OpsTimelineItem["kind"], string> = {
  created: "알림 생성",
  status_change: "상태 변경",
  revert: "상태 역전환",
  deleted: "알림 삭제",
  booking_created: "예약 접수",
  booking_pending_payment: "입금 대기",
  booking_paid: "결제 완료",
  booking_due_soon: "입금 기한 임박",
  booking_overdue: "입금 기한 경과",
  booking_auto_cancelled: "자동 취소",
};
const TIMELINE_VARIANT: Record<
  OpsTimelineItem["kind"],
  "default" | "secondary" | "destructive" | "outline"
> = {
  created: "default",
  status_change: "secondary",
  revert: "outline",
  deleted: "destructive",
  booking_created: "default",
  booking_pending_payment: "outline",
  booking_paid: "secondary",
  booking_due_soon: "outline",
  booking_overdue: "destructive",
  booking_auto_cancelled: "destructive",
};

function OpsDashboardPage() {
  const access = useAdminAccess();
  const canView = access.can("ops.view");
  useAccessAudit({
    ready: !access.loading,
    path: "/ops/dashboard",
    surface: "ops",
    allowed: canView && access.sessionVerified,
    reason: !access.signedIn
      ? "signed_out"
      : !access.sessionVerified
        ? "session_expired"
        : !canView
          ? "role_revoked"
          : null,
    roles: access.permissions,
  });

  const [metrics, setMetrics] = useState<OpsMetrics | null>(null);
  const [timeline, setTimeline] = useState<OpsTimelineItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [eventCount, setEventCount] = useState(0);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [rangeHours, setRangeHours] = useState<number>(168);
  const [statuses, setStatuses] = useState<OpsAlertStatus[]>(ALL_OPS_STATUSES);
  const prevSig = useRef<string | null>(null);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    try {
      const since = new Date(Date.now() - rangeHours * 3_600_000).toISOString();
      const [alerts, history, events] = await Promise.all([
        supabase
          .from("config_fallback_alerts")
          .select("id, status, created_at")
          .gte("created_at", since)
          .in("status", statuses)
          .order("created_at", { ascending: false })
          .limit(500),
        supabase
          .from("config_fallback_alert_status_history")
          .select("id, alert_id, from_status, to_status, note, changed_at")
          .gte("changed_at", since)
          .in("to_status", statuses)
          .order("changed_at", { ascending: false })
          .limit(1000),
        supabase
          .from("ops_dashboard_events")
          .select("id, event_type, occurred_at")
          .gte("occurred_at", since)
          .order("occurred_at", { ascending: false })
          .limit(500),
      ]);
      if (alerts.error) throw alerts.error;
      if (history.error) throw history.error;
      if (events.error) throw events.error;

      const alertRows = (alerts.data ?? []) as OpsAlertRow[];
      const historyRows = (history.data ?? []) as OpsHistoryDetailRow[];
      const next = buildOpsMetrics(
        alertRows,
        historyRows as unknown as OpsHistoryRow[],
        rangeHours,
        statuses,
      );
      setTimeline(buildOpsTimeline(alertRows, historyRows, (events.data ?? []) as OpsEventRow[]));
      const sig = `${next.rangeHours}:${next.statuses.join(",")}:${next.alertCount}:${next.statusChangeCount}:${next.lastAlertAt}:${next.lastStatusChangeAt}`;
      if (prevSig.current !== null && prevSig.current !== sig) {
        setEventCount((c) => c + 1);
        const a = next.lastAlertAt ? Date.parse(next.lastAlertAt) : 0;
        const s = next.lastStatusChangeAt ? Date.parse(next.lastStatusChangeAt) : 0;
        const at = Math.max(a, s);
        if (at > 0) setLastEventAt(new Date(at).toISOString());
      }
      prevSig.current = sig;
      setMetrics(next);
      setError(null);
    } catch (e) {
      setError(safeActionError(e, "운영 대시보드를 불러오지 못했습니다."));
    } finally {
      setLoading(false);
    }
  }, [canView, rangeHours, statuses]);

  useEffect(() => {
    if (!canView) return;
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [canView, load]);

  // 추가·수정·삭제 모두 하나의 이벤트 스트림으로 받아 즉시 최신 집계를 재조회한다.
  useEffect(() => {
    if (!canView) return;
    let active = true;
    const scheduleReload = () => {
      setEventCount((c) => c + 1);
      setLastEventAt(new Date().toISOString());
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => {
        if (active) void load();
      }, 80);
    };
    const channel = supabase
      .channel("ops-dashboard-events")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "ops_dashboard_events" },
        scheduleReload,
      )
      .subscribe();
    return () => {
      active = false;
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      supabase.removeChannel(channel);
    };
  }, [canView, load]);

  const toggleStatus = (status: OpsAlertStatus) => {
    setStatuses((current) => {
      if (current.includes(status)) {
        return current.length === 1 ? current : current.filter((item) => item !== status);
      }
      return [...current, status];
    });
  };

  const maxDaily = Math.max(1, ...(metrics?.daily ?? []).map((d) => d.alerts + d.statusChanges));

  if (access.loading) {
    return (
      <main
        className="flex min-h-[60vh] items-center justify-center"
        data-testid="ops-dashboard-loading"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </main>
    );
  }

  // 저장된 세션이 서버 재검증을 통과하지 못하면(만료·변조) 재로그인 안내를 보여준다.
  if (!access.signedIn) {
    return (
      <AccessDeniedNotice
        reason="signed_out"
        redirectTo="/ops/dashboard"
        testId="ops-dashboard-signin"
      />
    );
  }

  if (!access.sessionVerified) {
    return (
      <AccessDeniedNotice
        reason="session_expired"
        redirectTo="/ops/dashboard"
        testId="ops-dashboard-signin"
      />
    );
  }

  if (!canView) {
    return (
      <AccessDeniedNotice
        reason="role_revoked"
        redirectTo="/ops/dashboard"
        testId="ops-dashboard-forbidden"
      />
    );
  }

  return (
    <main
      className="container mx-auto max-w-5xl px-4 py-8"
      data-testid="ops-dashboard"
      data-row-count={metrics?.alertCount ?? ""}
      data-status-change-count={metrics?.statusChangeCount ?? ""}
      data-event-count={eventCount}
      data-last-event-at={lastEventAt ?? ""}
      data-realtime-status={error ? "ERROR" : "REALTIME"}
      data-loading={loading ? "true" : "false"}
      data-range-hours={rangeHours}
      data-status-filter={statuses.join(",")}
    >
      <OpsBookingAlerts />
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">운영 대시보드</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            알림 추가·수정·삭제와 상태 역전환을 실시간으로 반영합니다.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={error ? "destructive" : "default"} data-testid="ops-poll-state">
            {error ? "갱신 오류" : loading ? "갱신 중…" : "실시간 연결 중"}
          </Badge>
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
            지금 새로고침
          </Button>
        </div>
      </header>

      {access.isAdmin && (
        <nav aria-label="관리자 업무" className="mb-6 flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="/admin">예약 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/support">고객 문의 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/support-content">FAQ·공지·정책 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/account-requests">회원 탈퇴 신청 검토</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/onboarding">입점 심사</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/news">소식 신고 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/admin/inquiry-reports">일반 문의 신고 관리</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/counselor-profile">상담사 소개 관리</Link>
          </Button>
        </nav>
      )}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">조회 조건</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="mb-2 text-sm font-medium">기간</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="운영 대시보드 기간 필터">
              {OPS_RANGE_HOURS.map((hours) => (
                <Button
                  key={hours}
                  type="button"
                  size="sm"
                  variant={rangeHours === hours ? "default" : "outline"}
                  aria-pressed={rangeHours === hours}
                  onClick={() => setRangeHours(hours)}
                >
                  {RANGE_LABELS[hours]}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">처리 상태</p>
            <div className="flex flex-wrap gap-4" role="group" aria-label="운영 대시보드 상태 필터">
              {ALL_OPS_STATUSES.map((status) => (
                <label key={status} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={statuses.includes(status)}
                    onCheckedChange={() => toggleStatus(status)}
                  />
                  {STATUS_LABELS[status]}
                </label>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {error && (
        <p className="mb-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="운영 요약 지표">
        <Stat
          label={`알림 수(${RANGE_LABELS[rangeHours]})`}
          value={`${metrics?.alertCount ?? 0}건`}
          testId="ops-alert-count"
        />
        <Stat
          label="상태 변경 수"
          value={`${metrics?.statusChangeCount ?? 0}건`}
          testId="ops-status-change-count"
        />
        <Stat label="미처리" value={`${metrics?.openCount ?? 0}건`} testId="ops-open-count" />
        <Stat
          label="처리 중"
          value={`${metrics?.inProgressCount ?? 0}건`}
          testId="ops-in-progress-count"
        />
        <Stat label="완료" value={`${metrics?.resolvedCount ?? 0}건`} testId="ops-resolved-count" />
      </section>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">기간별 알림 / 상태 변경</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex h-40 items-end gap-1" data-testid="ops-daily-chart">
            {(metrics?.daily ?? []).map((d) => (
              <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
                <div className="flex h-32 w-full flex-col justify-end">
                  <div
                    className="w-full bg-primary/70"
                    style={{ height: `${(d.alerts / maxDaily) * 100}%` }}
                    title={`${d.date} 알림 ${d.alerts}건`}
                  />
                  <div
                    className="w-full bg-muted-foreground/50"
                    style={{ height: `${(d.statusChanges / maxDaily) * 100}%` }}
                    title={`${d.date} 상태변경 ${d.statusChanges}건`}
                  />
                </div>
                <span className="text-[10px] text-muted-foreground">{d.date.slice(5)}</span>
              </div>
            ))}
            {(metrics?.daily.length ?? 0) === 0 && (
              <p className="text-sm text-muted-foreground">표시할 데이터가 없습니다.</p>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="mb-6">
        <MotionPerfMonitor
          rowCount={metrics?.alertCount}
          statusChangeCount={metrics?.statusChangeCount}
          realtimeStatus={error ? "ERROR" : "REALTIME"}
          realtimeEventCount={eventCount}
          lastRealtimeEventAt={lastEventAt}
          loading={loading}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">최근 알림</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2" data-testid="ops-recent-list">
            {(metrics?.recent ?? []).map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
              >
                <span className="text-muted-foreground">설정 폴백 알림</span>
                <Badge variant={r.status === "resolved" ? "default" : "secondary"}>
                  {STATUS_LABELS[r.status as OpsAlertStatus] ?? r.status}
                </Badge>
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(r.createdAt).toLocaleString("ko-KR")}
                </span>
              </li>
            ))}
            {(metrics?.recent.length ?? 0) === 0 && (
              <li className="text-sm text-muted-foreground">최근 알림이 없습니다.</li>
            )}
          </ul>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">변경 이력 (생성·상태 변경·역전환·삭제)</CardTitle>
        </CardHeader>
        <CardContent>
          <ul
            className="space-y-2"
            data-testid="ops-timeline-list"
            data-timeline-count={timeline.length}
          >
            {timeline.map((item) => (
              <li
                key={item.key}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
                data-testid="ops-timeline-item"
                data-kind={item.kind}
              >
                <Badge variant={TIMELINE_VARIANT[item.kind]}>{TIMELINE_LABELS[item.kind]}</Badge>
                {item.fromStatus && (
                  <span className="text-muted-foreground">
                    {STATUS_LABELS[item.fromStatus as OpsAlertStatus] ?? item.fromStatus} →{" "}
                    {STATUS_LABELS[item.toStatus as OpsAlertStatus] ?? item.toStatus}
                  </span>
                )}
                {!item.fromStatus && item.toStatus && (
                  <span className="text-muted-foreground">
                    {STATUS_LABELS[item.toStatus as OpsAlertStatus] ?? item.toStatus}
                  </span>
                )}
                {item.note && <span className="text-xs text-muted-foreground">“{item.note}”</span>}
                {item.alertId && (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {item.alertId.slice(0, 8)}
                  </span>
                )}
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(item.at).toLocaleString("ko-KR")}
                </span>
              </li>
            ))}
            {timeline.length === 0 && (
              <li className="text-sm text-muted-foreground">선택한 기간에 변경 이력이 없습니다.</li>
            )}
          </ul>
        </CardContent>
      </Card>

      <OpsOverdueBookings />
      <UnpaidAgingChart />
      <OpsBookingStats />
    </main>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}
