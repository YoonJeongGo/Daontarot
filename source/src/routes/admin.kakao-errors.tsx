import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useDebouncedPageReset } from "@/hooks/use-debounced-page-reset";
import { format } from "date-fns";
import {
  Loader2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  CheckCircle2,
  RotateCcw,
  CalendarIcon,
  Search,
  X,
  ArrowUpDown,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/admin/kakao-errors")({
  head: () => ({
    meta: [{ title: "카카오 로그인 오류 로그 — 관리자" }],
  }),
  validateSearch: (search: Record<string, unknown>) => {
    const allowed: SortOption[] = [
      "created_at_desc",
      "created_at_asc",
      "stage_asc",
      "stage_desc",
      "code_asc",
      "code_desc",
    ];
    const raw = typeof search.sortBy === "string" ? (search.sortBy as SortOption) : undefined;
    const rawPage = typeof search.page === "number" ? search.page : Number(search.page);
    const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : undefined;
    return {
      sortBy: raw && allowed.includes(raw) ? raw : undefined,
      page,
    };
  },
  beforeLoad: async ({ location }) => {
    const params = new URLSearchParams(location.search);
    const rawSortBy = params.get("sortBy");
    const rawPage = params.get("page");
    let invalid = false;
    const next: Record<string, string> = {};
    params.forEach((v, k) => (next[k] = v));
    if (rawSortBy) {
      const allowed = [
        "created_at_desc",
        "created_at_asc",
        "stage_asc",
        "stage_desc",
        "code_asc",
        "code_desc",
      ];
      if (!allowed.includes(rawSortBy)) {
        invalid = true;
        delete next.sortBy;
      }
    }
    if (rawPage !== null) {
      const n = Number(rawPage);
      if (!Number.isInteger(n) || n < 1) {
        invalid = true;
        delete next.page;
      } else if (n === 1) {
        // strip default
        invalid = true;
        delete next.page;
      }
    }
    if (invalid) {
      throw redirect({
        to: "/admin/kakao-errors",
        search: {
          sortBy: next.sortBy as never,
          page: next.page as never,
        },
        replace: true,
      });
    }
  },
  component: KakaoErrorsPage,
});

const STAGE_LABELS: Record<string, string> = {
  authorize: "1단계 · 카카오 인가 코드 수신",
  config: "0단계 · 서버 설정 확인",
  token_exchange: "2단계 · access_token 교환",
  user_info: "3단계 · 카카오 사용자 정보 조회",
  create_user: "4단계 · 회원 계정 생성",
  profile_update: "5단계 · 프로필 저장",
  magiclink: "6단계 · 로그인 세션 발급",
};

type KakaoErrorRow = {
  id: string;
  stage: string;
  code: string;
  message: string | null;
  detail: unknown;
  user_agent: string | null;
  ip: string | null;
  referer: string | null;
  created_at: string;
  status: string;
  resolved_at: string | null;
  resolved_by: string | null;
};

type StatusFilter = "all" | "unresolved" | "resolved";
type SortOption =
  | "created_at_desc"
  | "created_at_asc"
  | "stage_asc"
  | "stage_desc"
  | "code_asc"
  | "code_desc";

const SORT_LABELS: Record<SortOption, string> = {
  created_at_desc: "최신순",
  created_at_asc: "오래된순",
  stage_asc: "단계 오름차순",
  stage_desc: "단계 내림차순",
  code_asc: "에러코드 오름차순",
  code_desc: "에러코드 내림차순",
};

type StoredFilters = {
  statusFilter: StatusFilter;
  stageFilter: string;
  codeFilter: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy: SortOption;
};

const DEFAULT_FILTERS: StoredFilters = {
  statusFilter: "unresolved",
  stageFilter: "all",
  codeFilter: "",
  dateFrom: undefined,
  dateTo: undefined,
  sortBy: "created_at_desc",
};

function KakaoErrorsPage() {
  const { user } = useAuth();
  // Identity changes discard private rows, filters and pending save timers.
  // Refreshing the same user's auth object keeps their in-progress input.
  return <KakaoErrorsSession key={user?.id ?? "signed-out"} />;
}

function KakaoErrorsSession() {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;
  const navigate = useNavigate();
  const search = Route.useSearch();
  const sessionActive = useRef(true);
  const loadSequence = useRef(0);
  useEffect(() => {
    sessionActive.current = true;
    return () => {
      sessionActive.current = false;
      loadSequence.current += 1;
    };
  }, []);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [rows, setRows] = useState<KakaoErrorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(DEFAULT_FILTERS.statusFilter);
  const [stageFilter, setStageFilter] = useState<string>(DEFAULT_FILTERS.stageFilter);
  const [codeFilter, setCodeFilter] = useState<string>(DEFAULT_FILTERS.codeFilter);
  const [dateFrom, setDateFrom] = useState<Date | undefined>(undefined);
  const [dateTo, setDateTo] = useState<Date | undefined>(undefined);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const sortBy: SortOption = search.sortBy ?? DEFAULT_FILTERS.sortBy;
  const setSortBy = (next: SortOption) => {
    navigate({
      to: "/admin/kakao-errors",
      search: (prev: { sortBy?: SortOption; page?: number }) => ({
        page: prev.page,
        sortBy: next === DEFAULT_FILTERS.sortBy ? undefined : next,
      }),
      replace: true,
    });
  };

  const PAGE_SIZE = 25;
  const page: number = search.page ?? 1;
  const setPage = (nextPage: number) => {
    navigate({
      to: "/admin/kakao-errors",
      search: (prev: { sortBy?: SortOption; page?: number }) => ({
        sortBy: prev.sortBy,
        page: nextPage <= 1 ? undefined : nextPage,
      }),
      replace: true,
    });
  };
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useDebouncedPageReset({
    page,
    reset: () => setPage(1),
    deps: [statusFilter, stageFilter, codeFilter, dateFrom, dateTo],
  });

  // Load saved filters from user_preferences once admin status is confirmed.
  useEffect(() => {
    if (!isAdmin || !userId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("user_preferences")
        .select("admin_kakao_error_filters")
        .eq("user_id", userId)
        .maybeSingle();
      if (cancelled || !sessionActive.current) return;
      const saved = (data?.admin_kakao_error_filters ?? null) as Partial<StoredFilters> | null;
      if (saved && typeof saved === "object") {
        if (saved.statusFilter) setStatusFilter(saved.statusFilter);
        if (saved.stageFilter) setStageFilter(saved.stageFilter);
        if (typeof saved.codeFilter === "string") setCodeFilter(saved.codeFilter);
        if (saved.dateFrom) setDateFrom(new Date(saved.dateFrom));
        if (saved.dateTo) setDateTo(new Date(saved.dateTo));
        if (saved.sortBy && !search.sortBy) setSortBy(saved.sortBy);
      }
      setPrefsLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
    // Hydrate once per authorized identity, not on token-object or URL changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, userId]);

  // Persist filters to the user's preferences row whenever they change.
  useEffect(() => {
    if (!isAdmin || !prefsLoaded || !userId) return;
    const payload: StoredFilters = {
      statusFilter,
      stageFilter,
      codeFilter,
      dateFrom: dateFrom ? dateFrom.toISOString() : undefined,
      dateTo: dateTo ? dateTo.toISOString() : undefined,
      sortBy,
    };
    const t = setTimeout(() => {
      if (!sessionActive.current) return;
      supabase
        .from("user_preferences")
        .upsert({ user_id: userId, admin_kakao_error_filters: payload }, { onConflict: "user_id" })
        .then(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [
    isAdmin,
    prefsLoaded,
    userId,
    statusFilter,
    stageFilter,
    codeFilter,
    dateFrom,
    dateTo,
    sortBy,
  ]);

  useEffect(() => {
    if (!authLoading && !user)
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
  }, [authLoading, user, navigate]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", userId)
        .eq("role", "admin")
        .maybeSingle();
      if (!cancelled && sessionActive.current) setIsAdmin(!!data);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const load = async () => {
    if (!isAdmin || !prefsLoaded || !userId || !sessionActive.current) return;
    const request = ++loadSequence.current;
    setLoading(true);
    const separator = sortBy.lastIndexOf("_");
    const col = sortBy.slice(0, separator);
    const dir = sortBy.slice(separator + 1);
    let query = supabase
      .from("kakao_login_errors")
      .select("*")
      .order(col, { ascending: dir === "asc" })
      .limit(500);

    if (statusFilter !== "all") {
      query = query.eq("status", statusFilter);
    }
    if (stageFilter !== "all") {
      query = query.eq("stage", stageFilter);
    }
    if (codeFilter.trim()) {
      query = query.ilike("code", `%${codeFilter.trim()}%`);
    }
    if (dateFrom) {
      const start = new Date(dateFrom);
      start.setHours(0, 0, 0, 0);
      query = query.gte("created_at", start.toISOString());
    }
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      query = query.lte("created_at", end.toISOString());
    }

    const { data, error } = await query;
    if (!sessionActive.current || request !== loadSequence.current) return;
    if (!error && data) setRows(data as KakaoErrorRow[]);
    setLoading(false);
    if (page !== 1) setPage(1);
  };

  useEffect(() => {
    if (isAdmin && prefsLoaded) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, prefsLoaded, statusFilter, stageFilter, sortBy]);

  const applyFilters = () => {
    load();
  };

  const resetFilters = () => {
    setDateFrom(undefined);
    setDateTo(undefined);
    setStageFilter(DEFAULT_FILTERS.stageFilter);
    setCodeFilter(DEFAULT_FILTERS.codeFilter);
    setStatusFilter(DEFAULT_FILTERS.statusFilter);
    setSortBy(DEFAULT_FILTERS.sortBy);
    setPage(1);
  };

  const updateStatus = async (id: string, next: "unresolved" | "resolved") => {
    if (!isAdmin || !prefsLoaded || !userId || !sessionActive.current) return;
    setUpdatingId(id);
    const { error } = await supabase
      .from("kakao_login_errors")
      .update({
        status: next,
        resolved_at: next === "resolved" ? new Date().toISOString() : null,
        resolved_by: next === "resolved" ? userId : null,
      })
      .eq("id", id);
    if (!sessionActive.current) return;
    setUpdatingId(null);
    if (!error) {
      if (statusFilter !== "all") {
        setRows((prev) => prev.filter((r) => r.id !== id));
      } else {
        setRows((prev) =>
          prev.map((r) =>
            r.id === id
              ? {
                  ...r,
                  status: next,
                  resolved_at: next === "resolved" ? new Date().toISOString() : null,
                }
              : r,
          ),
        );
      }
    }
  };

  if (authLoading || isAdmin === null || (isAdmin && !prefsLoaded)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="flex-1 flex items-center justify-center px-4 py-16">
          <div className="text-center">
            <p className="text-muted-foreground">관리자 권한이 필요합니다.</p>
            <Link to="/" className="text-sm text-gold hover:underline mt-3 inline-block">
              홈으로
            </Link>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-10">
        <div className="flex items-center justify-between mb-6">
          <div>
            <Link
              to="/admin"
              className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground mb-2"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> 관리자 홈
            </Link>
            <h1 className="font-display text-2xl font-semibold">카카오 로그인 오류 로그</h1>
            <p className="text-sm text-muted-foreground mt-1">
              {loading ? "불러오는 중..." : `총 ${rows.length}건의 오류 기록`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span className="ml-2">새로고침</span>
            </Button>
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-card/40 p-4 mb-6 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">시작일</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                      "w-36 justify-start text-left font-normal",
                      !dateFrom && "text-muted-foreground",
                    )}
                  >
                    <CalendarIcon className="mr-2 h-3.5 w-3.5" />
                    {dateFrom ? format(dateFrom, "yyyy-MM-dd") : "날짜 선택"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={dateFrom}
                    onSelect={setDateFrom}
                    initialFocus
                    className="p-3 pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">종료일</label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className={cn(
                      "w-36 justify-start text-left font-normal",
                      !dateTo && "text-muted-foreground",
                    )}
                  >
                    <CalendarIcon className="mr-2 h-3.5 w-3.5" />
                    {dateTo ? format(dateTo, "yyyy-MM-dd") : "날짜 선택"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={dateTo}
                    onSelect={setDateTo}
                    initialFocus
                    className="p-3 pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">에러 단계</label>
              <Select value={stageFilter} onValueChange={setStageFilter}>
                <SelectTrigger className="w-44 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">전체 단계</SelectItem>
                  {Object.entries(STAGE_LABELS).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">에러 코드</label>
              <div className="flex items-center gap-2">
                <Input
                  placeholder="에러 코드 검색"
                  value={codeFilter}
                  onChange={(e) => setCodeFilter(e.target.value)}
                  className="w-40 text-xs h-8"
                  onKeyDown={(e) => e.key === "Enter" && applyFilters()}
                />
                <Button size="sm" variant="secondary" onClick={applyFilters}>
                  <Search className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">정렬</label>
              <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortOption)}>
                <SelectTrigger className="w-40 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(SORT_LABELS) as SortOption[]).map((key) => (
                    <SelectItem key={key} value={key}>
                      {SORT_LABELS[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-muted-foreground">상태</label>
              <Select
                value={statusFilter}
                onValueChange={(v) => setStatusFilter(v as StatusFilter)}
              >
                <SelectTrigger className="w-28 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unresolved">미확인</SelectItem>
                  <SelectItem value="resolved">조치완료</SelectItem>
                  <SelectItem value="all">전체</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Button variant="ghost" size="sm" onClick={resetFilters} className="h-8">
              <X className="h-3.5 w-3.5 mr-1" />
              초기화
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="py-20 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-20 text-center text-sm text-muted-foreground">
            기록된 오류가 없습니다.
          </div>
        ) : (
          <>
            <ul className="space-y-3">
              {pagedRows.map((r) => (
                <li key={r.id} className="rounded-2xl border border-border bg-card/40 p-4 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="font-mono text-destructive">{r.code}</span>
                    <span className="text-xs text-muted-foreground">
                      {STAGE_LABELS[r.stage] ?? r.stage}
                    </span>
                    <Badge
                      variant={r.status === "resolved" ? "secondary" : "destructive"}
                      className="text-[10px]"
                    >
                      {r.status === "resolved" ? "조치완료" : "미확인"}
                    </Badge>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {new Date(r.created_at).toLocaleString("ko-KR")}
                    </span>
                  </div>
                  {r.message && <p className="mt-2 text-foreground">{r.message}</p>}
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    {r.ip && (
                      <>
                        <dt>IP</dt>
                        <dd className="font-mono break-all">{r.ip}</dd>
                      </>
                    )}
                    {r.referer && (
                      <>
                        <dt>Referer</dt>
                        <dd className="font-mono break-all">{r.referer}</dd>
                      </>
                    )}
                    {r.user_agent && (
                      <>
                        <dt>UA</dt>
                        <dd className="font-mono break-all">{r.user_agent}</dd>
                      </>
                    )}
                  </dl>
                  {r.detail !== null && r.detail !== undefined && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                        상세 응답 보기
                      </summary>
                      <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-background/60 p-3 text-[11px] font-mono whitespace-pre-wrap break-all">
                        {typeof r.detail === "string"
                          ? r.detail
                          : JSON.stringify(r.detail, null, 2)}
                      </pre>
                    </details>
                  )}
                  <div className="mt-3 flex justify-end">
                    {r.status === "resolved" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={updatingId === r.id}
                        onClick={() => updateStatus(r.id, "unresolved")}
                      >
                        {updatingId === r.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span className="ml-1.5 text-xs">미확인으로 되돌리기</span>
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={updatingId === r.id}
                        onClick={() => updateStatus(r.id, "resolved")}
                      >
                        {updatingId === r.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span className="ml-1.5 text-xs">조치완료로 표시</span>
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {rows.length > PAGE_SIZE && (
              <div className="flex items-center justify-between mt-4 text-xs text-muted-foreground">
                <span>
                  {(currentPage - 1) * PAGE_SIZE + 1}–
                  {Math.min(currentPage * PAGE_SIZE, rows.length)} / {rows.length}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={currentPage <= 1}
                    onClick={() => setPage(currentPage - 1)}
                    className="gap-1"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> 이전
                  </Button>
                  <span className="tabular-nums">
                    {currentPage} / {totalPages}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={currentPage >= totalPages}
                    onClick={() => setPage(currentPage + 1)}
                    className="gap-1"
                  >
                    다음 <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
