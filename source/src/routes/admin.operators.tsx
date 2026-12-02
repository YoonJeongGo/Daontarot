import { safeActionError } from "@/lib/action-error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useAccessAudit } from "@/hooks/use-access-audit";
import { AccessDeniedNotice } from "@/components/access-denied-notice";

export const Route = createFileRoute("/admin/operators")({
  ssr: false,
  component: AdminOperatorsPage,
  head: () => ({
    meta: [
      { title: "운영자 계정 관리 — 역할 부여 안내 | 다온신타로" },
      {
        name: "description",
        content:
          "운영자 계정 생성부터 운영 대시보드 열람 권한(ops_viewer) 및 관리자 역할 부여까지 단계별로 안내하고 역할을 직접 부여·회수합니다.",
      },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "운영자 계정 관리 — 역할 부여 안내" },
      {
        property: "og:description",
        content: "운영자 계정 생성과 역할 부여를 단계별로 안내하는 관리자 화면입니다.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

type RoleName = "ops_viewer" | "admin";

type RoleRow = {
  id: string;
  user_id: string;
  role: string;
  created_at: string;
};

type ProfileRow = { user_id: string; display_name: string | null; nickname: string | null };

const ROLE_LABELS: Record<string, string> = {
  admin: "관리자(전체 권한)",
  ops_viewer: "운영 대시보드 열람",
  user: "일반 사용자",
};

/** 역할별로 어떤 작업이 가능한지 보여주기 위한 설명 라벨. */
const PERMISSION_LABELS: Record<string, string> = {
  "ops.view": "운영 대시보드 열람",
  "alerts.create": "알림 생성",
  "alerts.delete": "알림 삭제",
  "alerts.status_change": "알림 상태 변경",
  "alerts.revert": "알림 상태 역전환",
};

type PermissionRow = { role: string; permission: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function AdminOperatorsPage() {
  const access = useAdminAccess();
  const [rows, setRows] = useState<RoleRow[]>([]);
  const [profiles, setProfiles] = useState<Record<string, ProfileRow>>({});
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<RoleName>("ops_viewer");
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<ProfileRow[]>([]);
  const [permMap, setPermMap] = useState<PermissionRow[]>([]);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  // 단계별 안내 체크 상태 (이 브라우저에만 저장)
  const [stepDone, setStepDone] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      const raw = localStorage.getItem("operator-onboarding-steps");
      if (raw) setStepDone(JSON.parse(raw) as Record<string, boolean>);
    } catch {
      /* 저장값이 손상된 경우 무시 */
    }
  }, []);
  const toggleStep = useCallback((id: string) => {
    setStepDone((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem("operator-onboarding-steps", JSON.stringify(next));
      } catch {
        /* 저장 실패는 무시 */
      }
      return next;
    });
  }, []);

  const denyReason = !access.signedIn
    ? ("signed_out" as const)
    : !access.sessionVerified
      ? ("session_expired" as const)
      : !access.isAdmin
        ? ("role_revoked" as const)
        : null;

  useAccessAudit({
    ready: !access.loading,
    path: "/admin/operators",
    surface: "admin",
    allowed: !denyReason,
    reason: denyReason,
    roles: access.permissions,
  });

  const load = useCallback(async () => {
    if (!access.isAdmin) return;
    setLoading(true);
    const { data, error } = await supabase
      .from("user_roles")
      .select("id, user_id, role, created_at")
      .in("role", ["admin", "ops_viewer"])
      .order("created_at", { ascending: false });
    if (error) {
      toast.error(safeActionError(error, "역할 목록을 불러오지 못했습니다."));
      setLoading(false);
      return;
    }
    const list = (data ?? []) as RoleRow[];
    setRows(list);
    const ids = Array.from(new Set(list.map((r) => r.user_id)));
    if (ids.length > 0) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("user_id, display_name, nickname")
        .in("user_id", ids);
      const map: Record<string, ProfileRow> = {};
      for (const p of (profs ?? []) as ProfileRow[]) map[p.user_id] = p;
      setProfiles(map);
    }
    const { data: perms } = await supabase
      .from("role_permissions")
      .select("role, permission")
      .order("role");
    setPermMap((perms ?? []) as PermissionRow[]);
    setLoading(false);
  }, [access.isAdmin]);

  useEffect(() => {
    if (access.loading) return;
    void load();
  }, [access.loading, load]);

  const runSearch = async () => {
    const q = search.trim();
    if (!q) {
      setFound([]);
      return;
    }
    const { data, error } = await supabase
      .from("profiles")
      .select("user_id, display_name, nickname")
      .or(`display_name.ilike.%${q}%,nickname.ilike.%${q}%`)
      .limit(10);
    if (error) {
      toast.error(safeActionError(error, "사용자를 검색하지 못했습니다."));
      return;
    }
    setFound((data ?? []) as ProfileRow[]);
  };

  const grant = async () => {
    const id = userId.trim();
    if (!UUID_RE.test(id)) {
      toast.error("올바른 사용자 UUID를 입력하세요.");
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("user_roles").insert({ user_id: id, role });
    setSaving(false);
    if (error) {
      toast.error(
        error.code === "23505"
          ? "이미 같은 역할이 부여되어 있습니다."
          : safeActionError(error, "역할을 부여하지 못했습니다."),
      );
      return;
    }
    toast.success(`${ROLE_LABELS[role]} 역할을 부여했습니다.`);
    setUserId("");
    void load();
  };

  const changeRole = async (row: RoleRow, next: RoleName) => {
    if (row.role === next) return;
    setUpdatingId(row.id);
    const { error } = await supabase.from("user_roles").update({ role: next }).eq("id", row.id);
    setUpdatingId(null);
    if (error) {
      toast.error(
        error.code === "23505"
          ? "해당 사용자에게 이미 그 역할이 있습니다."
          : safeActionError(error, "역할을 변경하지 못했습니다."),
      );
      return;
    }
    toast.success(`역할을 ${ROLE_LABELS[next]}(으)로 변경했습니다.`);
    void load();
  };

  const revoke = async (row: RoleRow) => {
    if (!window.confirm(`${ROLE_LABELS[row.role] ?? row.role} 역할을 회수할까요?`)) return;
    const { error } = await supabase.from("user_roles").delete().eq("id", row.id);
    if (error) {
      toast.error(safeActionError(error, "역할을 회수하지 못했습니다."));
      return;
    }
    toast.success("역할을 회수했습니다.");
    void load();
  };

  if (access.loading) {
    return (
      <main
        className="flex min-h-[60vh] items-center justify-center"
        data-testid="admin-operators-loading"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </main>
    );
  }

  if (denyReason) {
    return (
      <AccessDeniedNotice
        reason={denyReason}
        redirectTo="/admin/operators"
        testId="admin-operators-forbidden"
      />
    );
  }

  return (
    <main className="container mx-auto max-w-4xl px-4 py-8" data-testid="admin-operators">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">운영자 계정 관리</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          운영자 계정 생성부터 역할 부여·변경·회수까지 한 화면에서 진행합니다.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button asChild size="sm" variant="outline">
            <Link to="/admin/security-access">접근 기록 보기</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/admin/alert-history">알림 이력 보기</Link>
          </Button>
        </div>
      </header>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">단계별 안내</CardTitle>
          <p className="text-sm text-muted-foreground">
            아래 순서대로 진행하면 운영자 계정 생성부터 권한 확인까지 마칠 수 있습니다. 완료한
            단계는 체크해 두면 이 브라우저에 저장됩니다.
          </p>
        </CardHeader>
        <CardContent>
          <ol className="space-y-4 text-sm" data-testid="operator-steps">
            <Step
              n={1}
              id="login"
              done={stepDone}
              onToggle={toggleStep}
              title="운영자에게 로그인 안내"
              body="운영자가 로그인 화면에서 카카오 계정으로 최소 1회 로그인합니다. 로그인해야 계정과 프로필이 생성되고, 그 전에는 검색에 나타나지 않습니다."
              action={
                <Button asChild size="sm" variant="outline">
                  <Link to="/login">로그인 화면 열기</Link>
                </Button>
              }
            />
            <Step
              n={2}
              id="uuid"
              done={stepDone}
              onToggle={toggleStep}
              title="사용자 UUID 확인"
              body="아래 사용자 검색에서 이름/닉네임으로 검색해 해당 운영자의 UUID를 복사합니다. 이름을 모르면 운영자에게 마이페이지의 사용자 ID를 물어보면 됩니다."
            />
            <Step
              n={3}
              id="grant"
              done={stepDone}
              onToggle={toggleStep}
              title="역할 부여"
              body="운영 대시보드만 볼 운영자에게는 ops_viewer, 알림 생성·삭제·상태 변경까지 필요한 담당자에게는 admin 역할을 부여합니다. 아래 권한 매핑 표에서 역할별로 가능한 작업을 확인할 수 있습니다."
            />
            <Step
              n={4}
              id="access"
              done={stepDone}
              onToggle={toggleStep}
              title="접속 확인"
              body="운영자가 새로고침 또는 재로그인 후 운영 대시보드에 접속되는지 확인합니다. 권한이 아직 반영되지 않으면 재로그인하면 즉시 적용됩니다."
              action={
                <Button asChild size="sm" variant="outline">
                  <Link to="/ops/dashboard">운영 대시보드 열기</Link>
                </Button>
              }
            />
            <Step
              n={5}
              id="verify"
              done={stepDone}
              onToggle={toggleStep}
              title="동작 확인(알림 생성 → 역전환 → 삭제)"
              body="관리자 화면에서 테스트 알림을 만들고, 상태를 '처리 중'으로 바꾼 뒤 '미처리로 되돌리기'로 역전환하고, 마지막에 삭제합니다. 각 작업 직후 운영 대시보드의 건수와 변경 타임라인이 즉시 갱신되는지 함께 확인합니다. 확인이 끝나면 테스트 알림은 삭제해 주세요."
              action={
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline">
                    <Link to="/admin/config-fallback-alerts">알림 관리 열기</Link>
                  </Button>
                  <Button asChild size="sm" variant="outline">
                    <Link to="/admin/alert-history">알림 이력 확인</Link>
                  </Button>
                </div>
              }
            />
            <Step
              n={6}
              id="audit"
              done={stepDone}
              onToggle={toggleStep}
              title="접근 기록 확인"
              body="운영자가 접속한 기록이 접근 기록 화면에 남는지 확인합니다. 권한 회수 후에는 차단 기록이 남는지도 함께 확인하세요."
              action={
                <Button asChild size="sm" variant="outline">
                  <Link to="/admin/security-access">접근 기록 열기</Link>
                </Button>
              }
            />
          </ol>
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">사용자 검색</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="이름 또는 닉네임"
              className="max-w-xs"
              aria-label="사용자 검색어"
            />
            <Button type="button" variant="outline" onClick={() => void runSearch()}>
              검색
            </Button>
          </div>
          <ul className="space-y-2" data-testid="operator-search-results">
            {found.map((p) => (
              <li
                key={p.user_id}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
              >
                <span className="font-medium">{p.display_name ?? p.nickname ?? "이름 없음"}</span>
                <span className="font-mono text-xs text-muted-foreground">{p.user_id}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => setUserId(p.user_id)}
                >
                  선택
                </Button>
              </li>
            ))}
            {found.length === 0 && (
              <li className="text-sm text-muted-foreground">검색 결과가 여기에 표시됩니다.</li>
            )}
          </ul>
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">역할 부여</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <div className="flex-1 min-w-[16rem]">
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="operator-user-id">
              사용자 UUID
            </label>
            <Input
              id="operator-user-id"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              className="font-mono"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="operator-role">
              역할
            </label>
            <select
              id="operator-role"
              className="h-10 rounded-md border bg-background px-3 text-sm"
              value={role}
              onChange={(e) => setRole(e.target.value as RoleName)}
            >
              <option value="ops_viewer">운영 대시보드 열람(ops_viewer)</option>
              <option value="admin">관리자(admin)</option>
            </select>
          </div>
          <Button onClick={() => void grant()} disabled={saving} data-testid="operator-grant">
            역할 부여
          </Button>
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">역할별 권한 매핑</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2" data-testid="role-permission-map">
            {(["admin", "ops_viewer"] as RoleName[]).map((r) => {
              const list = permMap.filter((p) => p.role === r);
              return (
                <div key={r} className="rounded-md border p-3" data-role={r}>
                  <p className="mb-2 text-sm font-medium">{ROLE_LABELS[r]}</p>
                  <ul className="space-y-1 text-sm text-muted-foreground">
                    {list.map((p) => (
                      <li key={p.permission} data-permission={p.permission}>
                        · {PERMISSION_LABELS[p.permission] ?? p.permission}
                      </li>
                    ))}
                    {list.length === 0 && <li>권한이 없습니다.</li>}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            권한 매핑은 서버에서 강제되며, 화면의 버튼 노출도 이 매핑을 따릅니다.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">현재 역할 보유자</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">불러오는 중…</p>
          ) : (
            <ul className="space-y-2" data-testid="operator-role-list">
              {rows.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
                >
                  <Badge variant={r.role === "admin" ? "default" : "secondary"}>
                    {ROLE_LABELS[r.role] ?? r.role}
                  </Badge>
                  <span className="font-medium">
                    {profiles[r.user_id]?.display_name ??
                      profiles[r.user_id]?.nickname ??
                      "이름 없음"}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">{r.user_id}</span>
                  <select
                    className="ml-auto h-8 rounded-md border bg-background px-2 text-xs"
                    aria-label={`${r.user_id} 역할 변경`}
                    data-testid="operator-role-select"
                    value={r.role}
                    disabled={updatingId === r.id}
                    onChange={(e) => void changeRole(r, e.target.value as RoleName)}
                  >
                    <option value="ops_viewer">운영 대시보드 열람(ops_viewer)</option>
                    <option value="admin">관리자(admin)</option>
                  </select>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    onClick={() => void revoke(r)}
                  >
                    회수
                  </Button>
                </li>
              ))}
              {rows.length === 0 && (
                <li className="text-sm text-muted-foreground">부여된 운영/관리 역할이 없습니다.</li>
              )}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

function Step({
  n,
  id,
  done,
  onToggle,
  title,
  body,
  action,
}: {
  n: number;
  id: string;
  done: Record<string, boolean>;
  onToggle: (id: string) => void;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  const checked = !!done[id];
  return (
    <li
      className="flex gap-3 rounded-md border p-3"
      data-testid={`operator-step-${id}`}
      data-done={checked ? "true" : "false"}
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
        {n}
      </span>
      <div className="flex-1">
        <label className="flex items-start gap-2 font-medium">
          <input
            type="checkbox"
            className="mt-1"
            checked={checked}
            onChange={() => onToggle(id)}
            aria-label={`${n}단계 ${title} 완료`}
          />
          <span className={checked ? "line-through text-muted-foreground" : undefined}>
            {title}
          </span>
        </label>
        <p className="mt-1 text-muted-foreground">{body}</p>
        {action && <div className="mt-2">{action}</div>}
      </div>
    </li>
  );
}
