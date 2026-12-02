import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useAccessAudit } from "@/hooks/use-access-audit";
import { AccessDeniedNotice } from "@/components/access-denied-notice";

export const Route = createFileRoute("/admin/security-access")({
  ssr: false,
  component: AdminSecurityAccessPage,
  head: () => ({
    meta: [
      { title: "접근 기록 — 관리자·운영 화면 보안 로그 | 다온신타로" },
      {
        name: "description",
        content:
          "운영 대시보드와 관리자 화면의 접근 허용·차단 기록을 기간과 사유별로 조회하는 보안 로그 화면입니다.",
      },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "접근 기록 — 관리자·운영 화면 보안 로그" },
      {
        property: "og:description",
        content: "누가 언제 어떤 관리 화면에 접근했고 왜 차단됐는지 확인합니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

type AccessEventRow = {
  id: string;
  user_id: string | null;
  path: string;
  surface: string;
  allowed: boolean;
  reason: string | null;
  roles: string[] | null;
  user_agent: string | null;
  created_at: string;
};

const RANGES = [
  { hours: 1, label: "최근 1시간" },
  { hours: 24, label: "최근 24시간" },
  { hours: 168, label: "최근 7일" },
];

const REASON_LABELS: Record<string, string> = {
  signed_out: "로그인 안 됨",
  session_expired: "세션 만료",
  role_revoked: "권한 회수",
  no_permission: "권한 없음",
};

const RESULT_FILTERS = [
  { key: "all", label: "전체" },
  { key: "allowed", label: "허용" },
  { key: "denied", label: "차단" },
] as const;

function AdminSecurityAccessPage() {
  const access = useAdminAccess();
  const [rows, setRows] = useState<AccessEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rangeHours, setRangeHours] = useState(24);
  const [result, setResult] = useState<(typeof RESULT_FILTERS)[number]["key"]>("all");
  const [search, setSearch] = useState("");

  const denyReason = !access.signedIn
    ? ("signed_out" as const)
    : !access.sessionVerified
      ? ("session_expired" as const)
      : !access.isAdmin
        ? ("no_permission" as const)
        : null;

  useAccessAudit({
    ready: !access.loading,
    path: "/admin/security-access",
    surface: "admin",
    allowed: !denyReason,
    reason: denyReason,
    roles: access.permissions,
  });

  const load = useCallback(async () => {
    if (!access.isAdmin) return;
    setLoading(true);
    const since = new Date(Date.now() - rangeHours * 3_600_000).toISOString();
    const { data, error: err } = await supabase
      .from("admin_access_events")
      .select("id, user_id, path, surface, allowed, reason, roles, user_agent, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(500);
    if (err) setError(safeActionError(err, "접근 기록을 불러오지 못했습니다."));
    else {
      setError(null);
      setRows((data ?? []) as AccessEventRow[]);
    }
    setLoading(false);
  }, [access.isAdmin, rangeHours]);

  useEffect(() => {
    if (access.loading) return;
    void load();
  }, [access.loading, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (result === "allowed" && !r.allowed) return false;
      if (result === "denied" && r.allowed) return false;
      if (!q) return true;
      return (
        r.path.toLowerCase().includes(q) ||
        (r.user_id ?? "").toLowerCase().includes(q) ||
        (r.reason ?? "").toLowerCase().includes(q)
      );
    });
  }, [rows, result, search]);

  const exportCsv = () => {
    const header = "발생시각,결과,화면,경로,사용자ID,사유,권한,브라우저";
    const lines = filtered.map((r) =>
      [
        r.created_at,
        r.allowed ? "허용" : "차단",
        r.surface,
        r.path,
        r.user_id ?? "",
        r.reason ? (REASON_LABELS[r.reason] ?? r.reason) : "",
        (r.roles ?? []).join(" "),
        (r.user_agent ?? "").replaceAll('"', '""'),
      ]
        .map((v) => `"${v}"`)
        .join(","),
    );
    const blob = new Blob([`\uFEFF${[header, ...lines].join("\n")}`], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `security-access-${rangeHours}h-${result}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (access.loading) {
    return (
      <main
        className="flex min-h-[60vh] items-center justify-center"
        data-testid="security-access-loading"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </main>
    );
  }

  if (denyReason) {
    return (
      <AccessDeniedNotice
        reason={denyReason}
        redirectTo="/admin/security-access"
        testId="security-access-denied"
      />
    );
  }

  return (
    <main className="container mx-auto max-w-5xl px-4 py-8" data-testid="admin-security-access">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">접근 기록</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            운영 대시보드와 관리자 화면의 접근 허용·차단 기록입니다.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="/admin/operators">운영자 관리</Link>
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
          <div className="flex flex-wrap gap-2" role="group" aria-label="접근 기록 기간 필터">
            {RANGES.map((r) => (
              <Button
                key={r.hours}
                size="sm"
                type="button"
                variant={rangeHours === r.hours ? "default" : "outline"}
                aria-pressed={rangeHours === r.hours}
                onClick={() => setRangeHours(r.hours)}
              >
                {r.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="접근 결과 필터">
            {RESULT_FILTERS.map((f) => (
              <Button
                key={f.key}
                size="sm"
                type="button"
                variant={result === f.key ? "default" : "outline"}
                aria-pressed={result === f.key}
                onClick={() => setResult(f.key)}
              >
                {f.label}
              </Button>
            ))}
          </div>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="경로, 사용자 ID, 사유"
            className="max-w-sm"
            aria-label="접근 기록 검색"
          />
        </CardContent>
      </Card>

      {error && (
        <p className="mb-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">접근 내역 ({filtered.length}건)</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2" data-testid="security-access-list" data-count={filtered.length}>
            {filtered.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
                data-testid="security-access-item"
                data-allowed={r.allowed ? "true" : "false"}
              >
                <Badge variant={r.allowed ? "default" : "destructive"}>
                  {r.allowed ? "허용" : "차단"}
                </Badge>
                <span className="font-medium">{r.path}</span>
                {r.reason && (
                  <span className="text-xs text-muted-foreground">
                    {REASON_LABELS[r.reason] ?? r.reason}
                  </span>
                )}
                {r.user_id && (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {r.user_id.slice(0, 8)}
                  </span>
                )}
                {(r.roles ?? []).length > 0 && (
                  <span className="text-[11px] text-muted-foreground">
                    {(r.roles ?? []).join(", ")}
                  </span>
                )}
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(r.created_at).toLocaleString("ko-KR")}
                </span>
              </li>
            ))}
            {filtered.length === 0 && (
              <li className="text-sm text-muted-foreground">조건에 맞는 접근 기록이 없습니다.</li>
            )}
          </ul>
        </CardContent>
      </Card>
    </main>
  );
}
