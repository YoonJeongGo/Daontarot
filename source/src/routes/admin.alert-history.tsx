import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Download, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useAccessAudit } from "@/hooks/use-access-audit";
import { AccessDeniedNotice } from "@/components/access-denied-notice";
import {
  OPS_RANGE_HOURS,
  buildOpsTimeline,
  type OpsAlertRow,
  type OpsEventRow,
  type OpsHistoryDetailRow,
  type OpsTimelineItem,
  type OpsTimelineKind,
} from "@/lib/ops-metrics";

export const Route = createFileRoute("/admin/alert-history")({
  ssr: false,
  component: AdminAlertHistoryPage,
  head: () => ({
    meta: [
      { title: "알림 이력 — 생성·상태 변경·역전환·삭제 | 다온신타로" },
      {
        name: "description",
        content:
          "운영 알림의 생성, 상태 변경, 상태 역전환, 삭제 이력을 기간·유형별로 조회하고 CSV로 내려받는 관리자 화면입니다.",
      },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "알림 이력 — 생성·상태 변경·역전환·삭제" },
      {
        property: "og:description",
        content: "운영 알림의 모든 변경 내역을 한 화면에서 추적합니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

const RANGE_LABELS: Record<number, string> = {
  1: "최근 1시간",
  24: "최근 24시간",
  168: "최근 7일",
};

const KIND_LABELS: Record<OpsTimelineKind, string> = {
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

const KIND_VARIANT: Record<OpsTimelineKind, "default" | "secondary" | "outline" | "destructive"> = {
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

const STATUS_LABELS: Record<string, string> = {
  open: "미처리",
  in_progress: "처리 중",
  resolved: "완료",
};

const ALL_KINDS: OpsTimelineKind[] = [
  "created",
  "status_change",
  "revert",
  "deleted",
  "booking_created",
  "booking_pending_payment",
  "booking_paid",
  "booking_due_soon",
  "booking_overdue",
  "booking_auto_cancelled",
];

function AdminAlertHistoryPage() {
  const access = useAdminAccess();
  const [items, setItems] = useState<OpsTimelineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rangeHours, setRangeHours] = useState(168);
  const [kinds, setKinds] = useState<OpsTimelineKind[]>(ALL_KINDS);
  const [search, setSearch] = useState("");

  const denyReason = !access.signedIn
    ? ("signed_out" as const)
    : !access.sessionVerified
      ? ("session_expired" as const)
      : !access.isAdmin
        ? ("role_revoked" as const)
        : null;

  useAccessAudit({
    ready: !access.loading,
    path: "/admin/alert-history",
    surface: "admin",
    allowed: !denyReason,
    reason: denyReason,
    roles: access.permissions,
  });

  const load = useCallback(async () => {
    if (!access.isAdmin) return;
    setLoading(true);
    try {
      const since = new Date(Date.now() - rangeHours * 3_600_000).toISOString();
      const [alerts, history, events] = await Promise.all([
        supabase
          .from("config_fallback_alerts")
          .select("id, status, created_at")
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(500),
        supabase
          .from("config_fallback_alert_status_history")
          .select("id, alert_id, from_status, to_status, note, changed_at")
          .gte("changed_at", since)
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

      setItems(
        buildOpsTimeline(
          (alerts.data ?? []) as OpsAlertRow[],
          (history.data ?? []) as OpsHistoryDetailRow[],
          (events.data ?? []) as OpsEventRow[],
          300,
        ),
      );
      setError(null);
    } catch (e) {
      setError(safeActionError(e, "알림 이력을 불러오지 못했습니다."));
    } finally {
      setLoading(false);
    }
  }, [access.isAdmin, rangeHours]);

  useEffect(() => {
    if (access.loading) return;
    void load();
  }, [access.loading, load]);

  // 알림 추가·수정·삭제 이벤트 스트림으로 이력을 즉시 갱신한다.
  useEffect(() => {
    if (!access.isAdmin) return;
    const channel = supabase
      .channel("admin-alert-history")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "ops_dashboard_events" },
        () => void load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [access.isAdmin, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (!kinds.includes(item.kind)) return false;
      if (!q) return true;
      return (
        (item.alertId ?? "").toLowerCase().includes(q) ||
        (item.note ?? "").toLowerCase().includes(q)
      );
    });
  }, [items, kinds, search]);

  const toggleKind = (kind: OpsTimelineKind) => {
    setKinds((current) =>
      current.includes(kind)
        ? current.length === 1
          ? current
          : current.filter((k) => k !== kind)
        : [...current, kind],
    );
  };

  /** 현재 화면에 적용된 필터 조건 요약 (CSV 머리말·파일명에 사용) */
  const filterSummary = useMemo(
    () => ({
      range: RANGE_LABELS[rangeHours] ?? `${rangeHours}시간`,
      kinds: kinds.map((k) => KIND_LABELS[k]).join(" / "),
      search: search.trim(),
    }),
    [rangeHours, kinds, search],
  );

  const exportCsv = () => {
    // 화면에 적용된 기간·유형·검색어 필터가 그대로 반영된 목록만 내려받는다.
    const meta = [
      `"조회 기간","${filterSummary.range}"`,
      `"변경 유형","${filterSummary.kinds}"`,
      `"검색어","${filterSummary.search.replaceAll('"', '""')}"`,
      `"내보낸 건수","${filtered.length}"`,
      `"내보낸 시각","${new Date().toISOString()}"`,
      "",
    ];
    const header = "발생시각,유형,알림ID,이전상태,이후상태,메모";
    const rows = filtered.map((i) =>
      [
        i.at,
        KIND_LABELS[i.kind],
        i.alertId ?? "",
        i.fromStatus ?? "",
        i.toStatus ?? "",
        (i.note ?? "").replaceAll('"', '""'),
      ]
        .map((v) => `"${v}"`)
        .join(","),
    );
    const blob = new Blob([`\uFEFF${[...meta, header, ...rows].join("\n")}`], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const kindPart = kinds.length === ALL_KINDS.length ? "all" : kinds.join("-");
    const searchPart = filterSummary.search
      ? `-q_${filterSummary.search.replace(/[^0-9a-zA-Z가-힣_-]+/g, "_").slice(0, 24)}`
      : "";
    a.href = url;
    a.download = `alert-history-${rangeHours}h-${kindPart}${searchPart}-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.setAttribute("data-export-count", String(filtered.length));
    a.click();
    URL.revokeObjectURL(url);
  };

  if (access.loading) {
    return (
      <main
        className="flex min-h-[60vh] items-center justify-center"
        data-testid="alert-history-loading"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </main>
    );
  }

  if (denyReason) {
    return (
      <AccessDeniedNotice
        reason={denyReason}
        redirectTo="/admin/alert-history"
        testId="alert-history-forbidden"
      />
    );
  }

  return (
    <main className="container mx-auto max-w-5xl px-4 py-8" data-testid="admin-alert-history">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">알림 이력</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            알림 생성·상태 변경·역전환·삭제를 한 화면에서 추적합니다.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="/admin/config-fallback-alerts">알림 관리로</Link>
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
        </div>
      </header>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">조회 조건</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="mb-2 text-sm font-medium">기간</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="알림 이력 기간 필터">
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
            <p className="mb-2 text-sm font-medium">변경 유형</p>
            <div className="flex flex-wrap gap-4" role="group" aria-label="알림 이력 유형 필터">
              {ALL_KINDS.map((kind) => (
                <label key={kind} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={kinds.includes(kind)}
                    onCheckedChange={() => toggleKind(kind)}
                  />
                  {KIND_LABELS[kind]}
                </label>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">검색 (알림 ID / 메모)</p>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="알림 ID 또는 메모 내용"
              className="max-w-sm"
              aria-label="알림 이력 검색"
            />
          </div>
        </CardContent>
      </Card>

      {error && (
        <p className="mb-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">변경 내역 ({filtered.length}건)</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2" data-testid="admin-history-list" data-count={filtered.length}>
            {filtered.map((item) => (
              <li
                key={item.key}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
                data-testid="admin-history-item"
                data-kind={item.kind}
              >
                <Badge variant={KIND_VARIANT[item.kind]}>{KIND_LABELS[item.kind]}</Badge>
                {item.fromStatus && (
                  <span className="text-muted-foreground">
                    {STATUS_LABELS[item.fromStatus] ?? item.fromStatus} →{" "}
                    {STATUS_LABELS[item.toStatus ?? ""] ?? item.toStatus}
                  </span>
                )}
                {!item.fromStatus && item.toStatus && (
                  <span className="text-muted-foreground">
                    {STATUS_LABELS[item.toStatus] ?? item.toStatus}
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
            {filtered.length === 0 && (
              <li className="text-sm text-muted-foreground">조건에 맞는 변경 내역이 없습니다.</li>
            )}
          </ul>
        </CardContent>
      </Card>
    </main>
  );
}
