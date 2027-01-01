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
import { MotionPerfMonitor } from "@/components/motion-perf-monitor";
import { toast } from "@/lib/toast-dedupe";

import {
  ConfigFallbackDashboard,
  type DashboardFilters,
} from "@/components/config-fallback-dashboard";
import {
  buildAlertCsv,
  filterAlerts,
  filterByHandler,
  filterByStatus,
  STATUS_LABEL,
  UNASSIGNED,
  type AlertStatus,
  type AlertStatusHistoryRow,
  type ConfigFallbackAlertRow,
} from "@/lib/config-fallback-alerts";
import {
  createManualAlert,
  deleteFallbackAlert,
  getHandlerNames,
  listAlertHistory,
  listFallbackAlerts,
  listRecentStatusHistory,
  updateAlertStatus,
  watchFallbackAlerts,
} from "@/lib/config-fallback-data";
import { resolveTrendRange } from "@/lib/config-fallback-sla";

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

  const [filters, setFilters] = useState<DashboardFilters>({
    slaHours: 24,
    trendGranularity: "week",
    trendPreset: 30,
    customFrom: "",
    customTo: "",
  });
  const { trendPreset, customFrom, customTo } = filters;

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
    const { data, error } = await listFallbackAlerts();
    if (seq !== loadSeq.current) return;
    if (error) toast.error(safeActionError(error, "알림을 불러오지 못했습니다."));
    // 이전 렌더에 남아 있던 파생 캐시를 비우고 최신 데이터로만 교체한다.
    const alerts = (data ?? []) as ConfigFallbackAlertRow[];
    setRows(alerts);
    const { data: hist } = await listRecentStatusHistory();
    if (seq !== loadSeq.current) return;
    const histRows = (hist ?? []) as AlertStatusHistoryRow[];
    setAllHistory(histRows);
    setHistory({});

    const names = await getHandlerNames(alerts, histRows);
    if (seq !== loadSeq.current) return;
    setHandlerNames(names);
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
    const unsubscribe = watchFallbackAlerts(scheduleReload, setRealtimeStatus);
    return () => {
      if (queued) clearTimeout(queued);
      setRealtimeStatus("DISCONNECTED");
      unsubscribe();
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
  const trendRange = useMemo(
    () => resolveTrendRange(trendPreset, customFrom, customTo),
    [trendPreset, customFrom, customTo],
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
    const { error } = await createManualAlert();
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
    const { error } = await deleteFallbackAlert(row.id);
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
    const { error } = await updateAlertStatus(row.id, next, note);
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
    const { data, error } = await listAlertHistory(alertId);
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
    const blob = new Blob([buildAlertCsv(filtered)], { type: "text/csv;charset=utf-8;" });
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

        <ConfigFallbackDashboard
          rows={rows}
          allHistory={allHistory}
          handler={handler}
          handlerName={handlerName}
          setHandler={setHandler}
          filters={filters}
          updateFilters={(changes) => setFilters((current) => ({ ...current, ...changes }))}
          trendRange={trendRange}
        >
          <MotionPerfMonitor
            rowCount={rows.length}
            statusChangeCount={allHistory.length}
            realtimeStatus={realtimeStatus}
            realtimeEventCount={realtimeEventCount}
            lastRealtimeEventAt={lastRealtimeEventAt}
            loading={loading}
          />
        </ConfigFallbackDashboard>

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
