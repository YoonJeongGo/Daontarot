import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import {
  ChevronLeft,
  Loader2,
  RefreshCw,
  Download,
  Search,
  Save,
  Trash2,
  AlertTriangle,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { CleanupTrendChart } from "@/components/cleanup-trend-chart";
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
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";
import { sendCleanupAlertEmail } from "@/lib/cleanup-alert.functions";

export const Route = createFileRoute("/admin/payment-webhook-events")({
  head: () => ({
    meta: [
      { title: "결제 웹훅 이벤트 — 관리자" },
      {
        name: "description",
        content: "결제 웹훅 수신 이력과 최근 실패 원인·스택·응답 코드를 조회합니다.",
      },
      { property: "og:title", content: "결제 웹훅 이벤트 — 관리자" },
      { property: "og:description", content: "결제 웹훅 실패 원인과 스택 트레이스를 확인합니다." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: PaymentWebhookEventsPage,
});

export type WebhookEventRow = {
  id: string;
  event_id: string;
  provider: string;
  event_type: string;
  booking_id: string | null;
  status: string;
  payload: unknown;
  error_message: string | null;
  error_code: string | null;
  error_stack: string | null;
  error_detail: unknown;
  failure_stage: string | null;
  response_status: number | null;
  duration_ms: number | null;
  processed_at: string | null;
  created_at: string;
};

export const FAILED_STATUSES = ["failed", "rejected"] as const;

export type CleanupLogRow = {
  id: string;
  source: string;
  deleted_processed: number;
  deleted_failed: number;
  processed_days: number;
  failed_days: number;
  processed_cutoff: string;
  failed_cutoff: string;
  duration_ms: number;
  created_at: string;
};

export function statusTone(status: string) {
  if (status === "processed") return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
  if (status === "received") return "bg-amber-500/15 text-amber-400 border-amber-500/30";
  return "bg-destructive/15 text-destructive border-destructive/30";
}

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function PaymentWebhookEventsPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [rows, setRows] = useState<WebhookEventRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"failures" | "all" | "processed">("failures");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [processedDays, setProcessedDays] = useState("30");
  const [failedDays, setFailedDays] = useState("90");
  const [retentionBusy, setRetentionBusy] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupLogs, setCleanupLogs] = useState<CleanupLogRow[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [alertMs, setAlertMs] = useState("3000");
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertDismissed, setAlertDismissed] = useState(false);
  const [alertEmailEnabled, setAlertEmailEnabled] = useState(false);
  const [alertRecipients, setAlertRecipients] = useState("");

  useEffect(() => {
    if (!authLoading && !user) {
      navigate({ to: "/login", search: { redirectTo: "/admin/payment-webhook-events" } });
    }
  }, [authLoading, user, navigate]);

  useEffect(() => {
    if (!user) return;
    (async () => {
      const { data } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .eq("role", "admin")
        .maybeSingle();
      setIsAdmin(!!data);
    })();
  }, [user]);

  const load = useCallback(async () => {
    setLoading(true);
    let q = supabase
      .from("payment_webhook_events")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(300);
    if (statusFilter === "failures") q = q.in("status", FAILED_STATUSES as unknown as string[]);
    if (statusFilter === "processed") q = q.eq("status", "processed");
    const { data, error } = await q;
    if (error) toast.error(safeActionError(error, "결제 처리 기록을 불러오지 못했습니다."));
    setRows((data ?? []) as WebhookEventRow[]);
    setLoading(false);
  }, [statusFilter]);

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  const loadCleanupLogs = useCallback(async () => {
    setLogsLoading(true);
    const { data, error } = await supabase
      .from("payment_webhook_cleanup_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) toast.error(safeActionError(error, "정리 기록을 불러오지 못했습니다."));
    setCleanupLogs((data ?? []) as CleanupLogRow[]);
    setLogsLoading(false);
  }, []);

  useEffect(() => {
    if (isAdmin) void loadCleanupLogs();
  }, [isAdmin, loadCleanupLogs]);

  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      const { data } = await supabase
        .from("app_settings")
        .select("value")
        .eq("key", "payment_webhook_retention")
        .maybeSingle();
      const v = data?.value as { processed_days?: number; failed_days?: number } | undefined;
      if (v?.processed_days) setProcessedDays(String(v.processed_days));
      if (v?.failed_days) setFailedDays(String(v.failed_days));
    })();
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      const { data } = await supabase
        .from("app_settings")
        .select("value")
        .eq("key", "payment_webhook_cleanup_alert")
        .maybeSingle();
      const v = data?.value as { duration_ms?: number } | undefined;
      if (v?.duration_ms) setAlertMs(String(v.duration_ms));
      const e = data?.value as { email_enabled?: boolean; recipients?: string[] } | undefined;
      setAlertEmailEnabled(!!e?.email_enabled);
      if (Array.isArray(e?.recipients)) setAlertRecipients(e!.recipients!.join(", "));
    })();
  }, [isAdmin]);

  const saveAlertThreshold = async () => {
    const ms = Math.max(100, Number(alertMs) || 3000);
    const recipients = alertRecipients
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.includes("@"));
    setAlertBusy(true);
    const { error } = await supabase.from("app_settings").upsert(
      {
        key: "payment_webhook_cleanup_alert",
        value: {
          duration_ms: ms,
          email_enabled: alertEmailEnabled,
          recipients,
        },
      },
      { onConflict: "key" },
    );
    setAlertBusy(false);
    if (error) toast.error(safeActionError(error, "경고 기준을 저장하지 못했습니다."));
    else {
      setAlertDismissed(false);
      toast.success(`경고 임계치 저장됨 (${ms}ms)`);
    }
  };

  const thresholdMs = Math.max(100, Number(alertMs) || 3000);
  const slowLogs = cleanupLogs.filter((l) => l.duration_ms > thresholdMs);
  const latestSlow = slowLogs[0];

  useEffect(() => {
    if (!latestSlow) return;
    setAlertDismissed(false);
    toast.error(`정리 실행 지연 감지 — ${latestSlow.duration_ms}ms (임계치 ${thresholdMs}ms)`);
    if (!alertEmailEnabled) return;
    void (async () => {
      try {
        const r = await sendCleanupAlertEmail({
          data: {
            logId: latestSlow.id,
            durationMs: latestSlow.duration_ms,
            thresholdMs,
            source: latestSlow.source,
            deletedProcessed: latestSlow.deleted_processed,
            deletedFailed: latestSlow.deleted_failed,
            processedCutoff: latestSlow.processed_cutoff,
            failedCutoff: latestSlow.failed_cutoff,
            occurredAt: latestSlow.created_at,
            dashboardUrl: typeof window !== "undefined" ? window.location.href : undefined,
          },
        });
        if (r.ok && r.sent > 0) toast.success(`경고 이메일 발송됨 (${r.sent}명)`);
        else if (r.skipped === "no_email_provider")
          toast.error("이메일 발송 설정이 필요합니다 (이메일 도메인 설정)");
        else if (r.error)
          toast.error(safeActionError({ message: r.error }, "경고 이메일을 보내지 못했습니다."));
      } catch (e) {
        toast.error(safeActionError(e, "경고 이메일을 보내지 못했습니다."));
      }
    })();
  }, [latestSlow, thresholdMs, alertEmailEnabled]);

  const saveRetention = async () => {
    const p = Math.max(1, Number(processedDays) || 30);
    const f = Math.max(1, Number(failedDays) || 90);
    setRetentionBusy(true);
    const { error } = await supabase
      .from("app_settings")
      .upsert(
        { key: "payment_webhook_retention", value: { processed_days: p, failed_days: f } },
        { onConflict: "key" },
      );
    setRetentionBusy(false);
    if (error) toast.error(safeActionError(error, "보관 기간을 저장하지 못했습니다."));
    else toast.success(`보관 기간 저장됨 (성공 ${p}일 · 실패 ${f}일)`);
  };

  const runCleanup = async () => {
    setCleanupBusy(true);
    const { data, error } = await supabase.rpc("cleanup_payment_webhook_events");
    setCleanupBusy(false);
    if (error) {
      toast.error(safeActionError(error, "기록을 정리하지 못했습니다."));
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    toast.success(
      `정리 완료 — 성공 ${row?.deleted_processed ?? 0}건 · 실패 ${row?.deleted_failed ?? 0}건 삭제`,
    );
    void load();
    void loadCleanupLogs();
  };

  const filtered = rows.filter((r) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [
      r.event_id,
      r.provider,
      r.event_type,
      r.booking_id,
      r.error_code,
      r.error_message,
      r.failure_stage,
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  const exportCsv = () => {
    const header = [
      "created_at",
      "status",
      "failure_stage",
      "error_code",
      "response_status",
      "duration_ms",
      "provider",
      "event_type",
      "event_id",
      "booking_id",
      "error_message",
    ];
    const lines = [header.join(",")].concat(
      filtered.map((r) =>
        [
          r.created_at,
          r.status,
          r.failure_stage,
          r.error_code,
          r.response_status,
          r.duration_ms,
          r.provider,
          r.event_type,
          r.event_id,
          r.booking_id,
          r.error_message,
        ]
          .map(csvEscape)
          .join(","),
      ),
    );
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `payment-webhook-events-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (authLoading || isAdmin === null) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3">
        <p className="text-muted-foreground">관리자만 접근할 수 있습니다.</p>
        <Button asChild variant="ghost">
          <Link to="/">홈으로</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-10">
        <Link
          to="/admin"
          className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground mb-2"
        >
          <ChevronLeft className="h-3.5 w-3.5" /> 관리자 홈
        </Link>
        <h1 className="text-2xl font-semibold mb-1">결제 웹훅 이벤트</h1>
        <p className="text-sm text-muted-foreground mb-6">
          웹훅 수신·처리 이력과 실패 원인(단계·오류 코드·응답 코드·스택)을 확인합니다.
        </p>

        {slowLogs.length > 0 && !alertDismissed && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 p-4"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-4 w-4 mt-0.5 text-destructive shrink-0" />
              <div className="flex-1">
                <p className="text-sm font-medium text-destructive">
                  정리 실행 소요 시간이 임계치({thresholdMs}ms)를 초과했습니다 — 최근{" "}
                  {slowLogs.length}건
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {slowLogs.slice(0, 3).map((l) => (
                    <li key={l.id}>
                      {new Date(l.created_at).toLocaleString("ko-KR")} ·{" "}
                      {l.source === "scheduled" ? "자동 스케줄" : "즉시 실행"} · {l.duration_ms}ms ·{" "}
                      삭제 {l.deleted_processed + l.deleted_failed}건
                    </li>
                  ))}
                </ul>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setAlertDismissed(true)}
              >
                닫기
              </Button>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 mb-4">
          <h2 className="text-sm font-medium mb-1">보관 기간 · 자동 정리</h2>
          <p className="text-xs text-muted-foreground mb-3">
            설정한 기간이 지난 이벤트는 매일 자동으로 삭제됩니다.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-36">
              <label className="text-xs text-muted-foreground">성공 이벤트 보관(일)</label>
              <Input
                className="h-9"
                type="number"
                min={1}
                value={processedDays}
                onChange={(e) => setProcessedDays(e.target.value)}
              />
            </div>
            <div className="w-36">
              <label className="text-xs text-muted-foreground">실패 이벤트 보관(일)</label>
              <Input
                className="h-9"
                type="number"
                min={1}
                value={failedDays}
                onChange={(e) => setFailedDays(e.target.value)}
              />
            </div>
            <Button className="h-9" onClick={() => void saveRetention()} disabled={retentionBusy}>
              {retentionBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              저장
            </Button>
            <Button
              variant="ghost"
              className="h-9"
              onClick={() => void runCleanup()}
              disabled={cleanupBusy}
            >
              {cleanupBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              지금 정리
            </Button>
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-border/60 pt-4">
            <div className="w-44">
              <label className="text-xs text-muted-foreground">소요 시간 경고 임계치(ms)</label>
              <Input
                className="h-9"
                type="number"
                min={100}
                step={100}
                value={alertMs}
                onChange={(e) => setAlertMs(e.target.value)}
              />
            </div>
            <div className="min-w-[16rem] flex-1">
              <label className="text-xs text-muted-foreground">
                경고 이메일 수신자 (쉼표 구분)
              </label>
              <Input
                className="h-9"
                type="text"
                placeholder="admin@example.com, ops@example.com"
                value={alertRecipients}
                onChange={(e) => setAlertRecipients(e.target.value)}
              />
            </div>
            <label className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="h-4 w-4 accent-current"
                checked={alertEmailEnabled}
                onChange={(e) => setAlertEmailEnabled(e.target.checked)}
              />
              이메일 알림 사용
            </label>
            <Button className="h-9" onClick={() => void saveAlertThreshold()} disabled={alertBusy}>
              {alertBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              임계치 저장
            </Button>
            <p className="text-xs text-muted-foreground">
              임계치를 넘는 실행이 있으면 상단 경고 배너·알림과 함께 등록된 수신자에게 이메일이
              발송됩니다.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 mb-4">
          <div className="flex items-center gap-2 mb-1">
            <h2 className="text-sm font-medium">정리 실행 로그</h2>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs ml-auto"
              onClick={() => void loadCleanupLogs()}
              disabled={logsLoading}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${logsLoading ? "animate-spin" : ""}`} /> 새로고침
            </Button>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            자동 스케줄 및 즉시 정리 실행 결과(삭제 건수 · 적용 범위 · 소요 시간)를 기록합니다.
          </p>
          {logsLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-gold" />
            </div>
          ) : cleanupLogs.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 text-center">
              아직 정리 실행 기록이 없습니다.
            </p>
          ) : (
            <>
              <div className="mb-4 rounded-lg border border-border/60 bg-background/40 p-3">
                <p className="text-xs text-muted-foreground mb-2">
                  최근 실행 추이 (삭제 건수 · 소요 시간)
                </p>
                <p className="text-[11px] text-muted-foreground mb-1">
                  막대를 클릭하면 해당 실행의 상세 내역을 볼 수 있습니다.
                </p>
                <CleanupTrendChart
                  logs={cleanupLogs}
                  selectedId={selectedLogId}
                  onSelect={(id) => setSelectedLogId((prev) => (prev === id ? null : id))}
                />
                {(() => {
                  const sel = cleanupLogs.find((l) => l.id === selectedLogId);
                  if (!sel) return null;
                  return (
                    <div className="mt-3 rounded-lg border border-gold/30 bg-card/60 p-3">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <Badge variant="outline">
                          {sel.source === "scheduled" ? "자동 스케줄" : "즉시 실행"}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {new Date(sel.created_at).toLocaleString("ko-KR")}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs ml-auto"
                          onClick={() => setSelectedLogId(null)}
                        >
                          닫기
                        </Button>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <div>
                          <dt className="text-muted-foreground">성공 삭제</dt>
                          <dd className="text-sm">{sel.deleted_processed}건</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">실패 삭제</dt>
                          <dd className="text-sm">{sel.deleted_failed}건</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">총 삭제</dt>
                          <dd className="text-sm">
                            {sel.deleted_processed + sel.deleted_failed}건
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">소요 시간</dt>
                          <dd className="text-sm">{sel.duration_ms}ms</dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-muted-foreground">성공 적용 범위</dt>
                          <dd>
                            {sel.processed_days}일 이전 ·{" "}
                            {new Date(sel.processed_cutoff).toLocaleString("ko-KR")}
                          </dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-muted-foreground">실패 적용 범위</dt>
                          <dd>
                            {sel.failed_days}일 이전 ·{" "}
                            {new Date(sel.failed_cutoff).toLocaleString("ko-KR")}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  );
                })()}
              </div>
              <ul className="space-y-2">
                {cleanupLogs.map((l) => (
                  <li
                    key={l.id}
                    className={`rounded-lg border bg-background/40 p-3 ${
                      selectedLogId === l.id
                        ? "border-gold/60 ring-1 ring-gold/30"
                        : "border-border/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant="outline">
                        {l.source === "scheduled" ? "자동 스케줄" : "즉시 실행"}
                      </Badge>
                      <span>
                        성공 {l.deleted_processed}건 · 실패 {l.deleted_failed}건 삭제
                      </span>
                      <span className="text-xs text-muted-foreground">{l.duration_ms}ms</span>
                      <span className="text-xs text-muted-foreground ml-auto">
                        {new Date(l.created_at).toLocaleString("ko-KR")}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      범위 — 성공 {l.processed_days}일 이전(
                      {new Date(l.processed_cutoff).toLocaleString("ko-KR")}){" · "}실패{" "}
                      {l.failed_days}일 이전({new Date(l.failed_cutoff).toLocaleString("ko-KR")})
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="rounded-xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 mb-4 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label className="text-xs text-muted-foreground">검색</label>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                className="h-9 pl-8"
                placeholder="이벤트ID · 예약ID · 오류 코드 · 메시지"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <div className="min-w-[160px]">
            <label className="text-xs text-muted-foreground">상태</label>
            <Select
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}
            >
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="failures">실패만</SelectItem>
                <SelectItem value="processed">성공만</SelectItem>
                <SelectItem value="all">전체</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button variant="ghost" className="h-9" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 새로고침
          </Button>
          <Button variant="ghost" className="h-9" onClick={exportCsv} disabled={!filtered.length}>
            <Download className="h-3.5 w-3.5" /> CSV
          </Button>
        </div>

        {loading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground py-10 text-center">
            표시할 이벤트가 없습니다.
          </p>
        ) : (
          <ul className="space-y-3">
            {filtered.map((r) => (
              <li key={r.id} className="rounded-xl border border-border/60 bg-card/40 p-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant="outline" className={statusTone(r.status)}>
                    {r.status}
                  </Badge>
                  {r.failure_stage && <Badge variant="outline">단계: {r.failure_stage}</Badge>}
                  {r.error_code && <Badge variant="outline">코드: {r.error_code}</Badge>}
                  {r.response_status !== null && (
                    <Badge variant="outline">HTTP {r.response_status}</Badge>
                  )}
                  {r.duration_ms !== null && (
                    <span className="text-xs text-muted-foreground">{r.duration_ms}ms</span>
                  )}
                  <span className="text-xs text-muted-foreground ml-auto">
                    {new Date(r.created_at).toLocaleString("ko-KR")}
                  </span>
                </div>
                <p className="mt-2 text-sm break-all">
                  <span className="text-muted-foreground">
                    {r.provider} · {r.event_type} ·{" "}
                  </span>
                  {r.event_id}
                </p>
                {r.booking_id && (
                  <p className="text-xs text-muted-foreground break-all">예약 ID: {r.booking_id}</p>
                )}
                {r.error_message && (
                  <p className="mt-2 text-sm text-destructive break-words">{r.error_message}</p>
                )}
                {(r.error_stack != null || r.error_detail != null || r.payload != null) && (
                  <div className="mt-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                    >
                      {expanded === r.id ? "상세 접기" : "상세 보기 (스택 · 페이로드)"}
                    </Button>
                    {expanded === r.id && (
                      <div className="mt-2 space-y-2">
                        {r.error_stack && (
                          <pre className="text-[11px] whitespace-pre-wrap bg-muted/40 rounded-lg p-3 overflow-x-auto">
                            {r.error_stack}
                          </pre>
                        )}
                        {r.error_detail != null && (
                          <pre className="text-[11px] whitespace-pre-wrap bg-muted/40 rounded-lg p-3 overflow-x-auto">
                            {JSON.stringify(r.error_detail, null, 2)}
                          </pre>
                        )}
                        {r.payload != null && (
                          <pre className="text-[11px] whitespace-pre-wrap bg-muted/30 rounded-lg p-3 overflow-x-auto">
                            {JSON.stringify(r.payload, null, 2) as string}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
