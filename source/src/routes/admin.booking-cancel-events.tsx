import { safeActionError } from "@/lib/action-error";
import {
  createFileRoute,
  Link,
  useNavigate,
  stripSearchParams,
  redirect,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useDebouncedPageReset } from "@/hooks/use-debounced-page-reset";
import { zodValidator, fallback } from "@tanstack/zod-adapter";
import { z } from "zod";
import {
  Loader2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Download,
  Search,
  X,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Save,
  Trash2,
  BookmarkPlus,
  RotateCcw,
} from "lucide-react";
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
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";

export const Route = createFileRoute("/admin/booking-cancel-events")({
  head: () => ({
    meta: [{ title: "예약 취소 이벤트 — 관리자" }, { name: "robots", content: "noindex,nofollow" }],
  }),
  validateSearch: zodValidator(
    z.object({
      sortColumn: fallback(z.enum(["occurred_at", "event_type"]), "occurred_at").default(
        "occurred_at",
      ),
      sortDirection: fallback(z.enum(["asc", "desc"]), "desc").default("desc"),
      page: fallback(z.number().int().min(1), 1).default(1),
    }),
  ),
  search: {
    middlewares: [stripSearchParams({ sortColumn: "occurred_at", sortDirection: "desc", page: 1 })],
  },
  beforeLoad: ({ location }) => {
    const params = new URLSearchParams(location.search);
    const rawColumn = params.get("sortColumn");
    const rawDirection = params.get("sortDirection");
    const rawPage = params.get("page");
    const validColumns = new Set(["occurred_at", "event_type"]);
    const validDirections = new Set(["asc", "desc"]);

    let invalid = false;
    const next: Record<string, string> = {};
    params.forEach((value, key) => {
      next[key] = value;
    });

    if (rawColumn !== null && !validColumns.has(rawColumn)) {
      invalid = true;
      next.sortColumn = "occurred_at";
    }
    if (rawDirection !== null && !validDirections.has(rawDirection)) {
      invalid = true;
      next.sortDirection = "desc";
    }
    if (rawPage !== null) {
      const n = Number(rawPage);
      if (!Number.isInteger(n) || n < 1) {
        invalid = true;
        next.page = "1";
      }
    }

    if (invalid) {
      throw redirect({
        to: "/admin/booking-cancel-events",
        search: next,
        replace: true,
      });
    }
  },
  component: BookingCancelEventsPage,
});

type Row = {
  id: string;
  event_type: string;
  booking_id: string;
  was_paid: boolean;
  refund_policy: string | null;
  refund_amount: number | null;
  failure_message: string | null;
  duration_ms: number;
  source: string;
  occurred_at: string;
  user_id: string | null;
  user_agent: string | null;
  created_at: string;
  idempotency_key: string | null;
};

const todayStr = () => new Date().toISOString().slice(0, 10);
const offsetStr = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

type SortColumn = "occurred_at" | "event_type";
type SortDirection = "asc" | "desc";

type SavedSearch = {
  eventTypeSort?: "default" | "asc" | "desc";
  id: string;
  name: string;
  dateFrom: string;
  dateTo: string;
  bookingId: string;
  idemKey: string;
  eventType: "all" | "success" | "failure";
  sortColumn: SortColumn;
  sortDirection: SortDirection;
  scrollY?: number;
  createdAt: string;
};

const SAVED_KEY = "admin.bookingCancelEvents.savedSearches";
const loadSaved = (): SavedSearch[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    return raw ? (JSON.parse(raw) as SavedSearch[]) : [];
  } catch {
    return [];
  }
};
const persistSaved = (list: SavedSearch[]) => {
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
};

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function BookingCancelEventsPage() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  const [dateFrom, setDateFrom] = useState(offsetStr(-30));
  const [dateTo, setDateTo] = useState(todayStr());
  const [bookingId, setBookingId] = useState("");
  const [idemKey, setIdemKey] = useState("");
  const [eventType, setEventType] = useState<"all" | "success" | "failure">("all");

  const sortColumn: SortColumn = search.sortColumn;
  const sortDirection: SortDirection = search.sortDirection;
  const setSort = (column: SortColumn, direction: SortDirection) => {
    navigate({
      to: "/admin/booking-cancel-events",
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        sortColumn: column,
        sortDirection: direction,
        page: 1,
      }),
      replace: true,
    });
  };
  const setSortColumn = (column: SortColumn) => setSort(column, sortDirection);
  const setSortDirection = (direction: SortDirection) => setSort(sortColumn, direction);

  const PAGE_SIZE = 50;
  const page: number = search.page ?? 1;
  const setPage = (next: number) => {
    navigate({
      to: "/admin/booking-cancel-events",
      search: (prev: Record<string, unknown>) => ({ ...prev, page: next }),
      replace: true,
    });
  };
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useDebouncedPageReset({
    page,
    reset: () => setPage(1),
    deps: [dateFrom, dateTo, bookingId, idemKey, eventType],
  });

  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [newSearchName, setNewSearchName] = useState("");
  const [selectedSavedId, setSelectedSavedId] = useState<string>("");

  useEffect(() => {
    setSavedSearches(loadSaved());
  }, []);

  useEffect(() => {
    if (!authLoading && !user)
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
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

  const load = async () => {
    setLoading(true);
    let q = supabase.from("booking_cancel_events").select("*").limit(1000);

    q = q.order(sortColumn, { ascending: sortDirection === "asc" });

    if (dateFrom) {
      const s = new Date(dateFrom);
      s.setHours(0, 0, 0, 0);
      q = q.gte("occurred_at", s.toISOString());
    }
    if (dateTo) {
      const e = new Date(dateTo);
      e.setHours(23, 59, 59, 999);
      q = q.lte("occurred_at", e.toISOString());
    }
    if (bookingId.trim()) q = q.eq("booking_id", bookingId.trim());
    if (idemKey.trim()) q = q.eq("idempotency_key", idemKey.trim());
    if (eventType !== "all") {
      q = q.eq(
        "event_type",
        eventType === "success" ? "booking_cancel_success" : "booking_cancel_failure",
      );
    }
    const { data, error } = await q;
    if (error) {
      toast.error(safeActionError(error, "이벤트를 불러오지 못했습니다."));
    } else {
      setRows((data ?? []) as Row[]);
      if (page !== 1) setPage(1);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (isAdmin) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, sortColumn, sortDirection]);

  const downloadCsv = () => {
    if (rows.length === 0) {
      toast.error("다운로드할 이벤트가 없습니다");
      return;
    }
    const headers = [
      "id",
      "event_type",
      "booking_id",
      "was_paid",
      "refund_policy",
      "refund_amount",
      "failure_message",
      "duration_ms",
      "source",
      "occurred_at",
      "user_id",
      "user_agent",
      "idempotency_key",
      "created_at",
    ] as const;
    const lines = [headers.join(",")];
    for (const r of rows) {
      lines.push(headers.map((h) => csvEscape(r[h])).join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `booking-cancel-events_${todayStr()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const reset = () => {
    setDateFrom(offsetStr(-30));
    setDateTo(todayStr());
    setBookingId("");
    setIdemKey("");
    setEventType("all");
    setSort("occurred_at", "desc");
    setSelectedSavedId("");
    setPage(1);
  };

  const toggleSort = (column: SortColumn) => {
    if (sortColumn === column) {
      setSort(column, sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSort(column, column === "occurred_at" ? "desc" : "asc");
    }
  };

  const saveCurrentSearch = () => {
    const name = newSearchName.trim();
    if (!name) {
      toast.error("저장할 검색 이름을 입력하세요");
      return;
    }
    if (savedSearches.some((s) => s.name === name)) {
      toast.error("같은 이름의 저장된 검색이 이미 있습니다");
      return;
    }
    const item: SavedSearch = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      dateFrom,
      dateTo,
      bookingId: bookingId.trim(),
      idemKey: idemKey.trim(),
      eventType,
      sortColumn,
      sortDirection,
      scrollY: typeof window !== "undefined" ? Math.round(window.scrollY) : 0,
      createdAt: new Date().toISOString(),
    };
    const next = [item, ...savedSearches];
    setSavedSearches(next);
    persistSaved(next);
    setNewSearchName("");
    setSelectedSavedId(item.id);
    toast.success(`"${name}" 저장됨`);
  };

  const applySaved = (id: string) => {
    const s = savedSearches.find((x) => x.id === id);
    if (!s) return;
    setSelectedSavedId(id);
    setDateFrom(s.dateFrom);
    setDateTo(s.dateTo);
    setBookingId(s.bookingId);
    setIdemKey(s.idemKey);
    setEventType(s.eventType);

    let nextSortColumn: SortColumn;
    let nextSortDirection: SortDirection;

    // 하위호환: 이전 eventTypeSort 필드가 있으면 event_type 컬럼으로 마이그레이션
    if (s.eventTypeSort && !s.sortColumn) {
      const legacy = s.eventTypeSort as "default" | "asc" | "desc";
      nextSortColumn = "event_type";
      nextSortDirection = legacy === "asc" ? "asc" : "desc";
    } else {
      nextSortColumn = s.sortColumn ?? "occurred_at";
      nextSortDirection = s.sortDirection ?? "desc";
    }

    setSort(nextSortColumn, nextSortDirection);

    if (typeof window !== "undefined" && typeof s.scrollY === "number") {
      const y = s.scrollY;
      window.setTimeout(() => window.scrollTo({ top: y, behavior: "smooth" }), 250);
    }

    const sortLabel = nextSortColumn === "occurred_at" ? "발생시각" : "전송 결과";
    const dirLabel = nextSortDirection === "asc" ? "오름차순" : "내림차순";
    toast.success(`"${s.name}" 적용됨 — ${sortLabel} · ${dirLabel}`);
  };

  const deleteSaved = (id: string) => {
    const s = savedSearches.find((x) => x.id === id);
    if (!s) return;
    if (!window.confirm(`"${s.name}" 저장된 검색을 삭제할까요?`)) return;
    const next = savedSearches.filter((x) => x.id !== id);
    setSavedSearches(next);
    persistSaved(next);
    if (selectedSavedId === id) setSelectedSavedId("");
  };

  const sortArrow = (column: SortColumn) => {
    if (sortColumn !== column) return <ArrowUpDown className="h-3 w-3 text-muted-foreground" />;
    return sortDirection === "asc" ? (
      <ArrowUp className="h-3 w-3 text-gold" />
    ) : (
      <ArrowDown className="h-3 w-3 text-gold" />
    );
  };

  if (authLoading || isAdmin === null) {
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
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-10">
        <Link
          to="/admin"
          className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground mb-2"
        >
          <ChevronLeft className="h-3.5 w-3.5" /> 관리자 홈
        </Link>
        <h1 className="text-2xl font-semibold mb-1">예약 취소 이벤트</h1>
        <p className="text-sm text-muted-foreground mb-6">
          booking_cancel_events 로그를 기간 / 결과 / 예약ID / 멱등키로 검색하고 CSV로 내보냅니다.
        </p>

        <div className="rounded-xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3 mb-4">
          <div className="flex flex-wrap items-end gap-2 pb-3 border-b border-border/50">
            <div className="flex-1 min-w-[200px]">
              <label className="text-xs text-muted-foreground flex items-center gap-1">
                <BookmarkPlus className="h-3 w-3" /> 저장된 검색
              </label>
              <Select
                value={selectedSavedId || "__none__"}
                onValueChange={(v) => v !== "__none__" && applySaved(v)}
              >
                <SelectTrigger className="h-9">
                  <SelectValue
                    placeholder={savedSearches.length ? "불러올 검색 선택" : "저장된 검색 없음"}
                  />
                </SelectTrigger>
                <SelectContent>
                  {savedSearches.length === 0 && (
                    <SelectItem value="__none__" disabled>
                      저장된 검색 없음
                    </SelectItem>
                  )}
                  {savedSearches.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedSavedId && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => deleteSaved(selectedSavedId)}
                className="gap-1.5"
              >
                <Trash2 className="h-3.5 w-3.5" /> 삭제
              </Button>
            )}
            <div className="flex-1 min-w-[200px]">
              <label className="text-xs text-muted-foreground">현재 조건 저장</label>
              <Input
                value={newSearchName}
                onChange={(e) => setNewSearchName(e.target.value)}
                placeholder="검색 이름 (예: 최근 7일 실패)"
                className="h-9"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    saveCurrentSearch();
                  }
                }}
              />
            </div>
            <Button size="sm" onClick={saveCurrentSearch} className="gap-1.5">
              <Save className="h-3.5 w-3.5" /> 저장
            </Button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-7 gap-3">
            <div>
              <label className="text-xs text-muted-foreground">시작일</label>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="h-9"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">종료일</label>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="h-9"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">전송 결과</label>
              <Select
                value={eventType}
                onValueChange={(v) => setEventType(v as "all" | "success" | "failure")}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="전체" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">전체</SelectItem>
                  <SelectItem value="success">성공</SelectItem>
                  <SelectItem value="failure">실패</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">정렬 기준</label>
              <Select value={sortColumn} onValueChange={(v) => setSortColumn(v as SortColumn)}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="occurred_at">발생시각</SelectItem>
                  <SelectItem value="event_type">전송 결과</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">정렬 방향</label>
              <Select
                value={sortDirection}
                onValueChange={(v) => setSortDirection(v as SortDirection)}
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="asc">오름차순</SelectItem>
                  <SelectItem value="desc">내림차순</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">예약 ID (UUID)</label>
              <Input
                value={bookingId}
                onChange={(e) => setBookingId(e.target.value)}
                placeholder="booking_id 정확히 일치"
                className="h-9 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">멱등 키</label>
              <Input
                value={idemKey}
                onChange={(e) => setIdemKey(e.target.value)}
                placeholder="idempotency_key 정확히 일치"
                className="h-9 font-mono text-xs"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={load} disabled={loading} className="gap-1.5">
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              검색
            </Button>
            <Button size="sm" variant="outline" onClick={reset} className="gap-1.5">
              <X className="h-3.5 w-3.5" />
              초기화
            </Button>
            <Button size="sm" variant="outline" onClick={load} className="gap-1.5">
              <RefreshCw className="h-3.5 w-3.5" />
              새로고침
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={downloadCsv}
              disabled={rows.length === 0}
              className="gap-1.5 ml-auto"
            >
              <Download className="h-3.5 w-3.5" />
              CSV 다운로드 ({rows.length})
            </Button>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground pt-1">
            <span className="inline-flex items-center gap-1 rounded-md bg-gold/10 px-2 py-0.5 text-gold font-medium">
              {sortColumn === "occurred_at" ? "발생시각" : "전송 결과"}
              {sortDirection === "asc" ? " 오름차순" : " 내림차순"}
            </span>
            <span>정렬 적용 중</span>
            <button
              type="button"
              onClick={() => {
                setSort("occurred_at", "desc");
                toast.success("정렬 초기화: 발생시각 · 내림차순");
              }}
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-gold transition-colors"
              title="정렬 기본값으로 초기화"
            >
              <RotateCcw className="h-3 w-3" />
              정렬 초기화
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card/40 backdrop-blur-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead
                  className="cursor-pointer select-none"
                  onClick={() => toggleSort("occurred_at")}
                >
                  <span className="inline-flex items-center gap-1">
                    발생시각
                    {sortArrow("occurred_at")}
                  </span>
                </TableHead>
                <TableHead
                  className="cursor-pointer select-none"
                  onClick={() => toggleSort("event_type")}
                >
                  <span className="inline-flex items-center gap-1">
                    전송 결과
                    {sortArrow("event_type")}
                  </span>
                </TableHead>
                <TableHead>예약 ID</TableHead>
                <TableHead>결제</TableHead>
                <TableHead>환불정책</TableHead>
                <TableHead className="text-right">환불액</TableHead>
                <TableHead className="text-right">소요(ms)</TableHead>
                <TableHead>source</TableHead>
                <TableHead>실패사유</TableHead>
                <TableHead>idempotency_key</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center py-10">
                    <Loader2 className="h-5 w-5 animate-spin text-gold mx-auto" />
                  </TableCell>
                </TableRow>
              )}
              {!loading && rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={10}
                    className="text-center py-10 text-sm text-muted-foreground"
                  >
                    조건에 해당하는 이벤트가 없습니다.
                  </TableCell>
                </TableRow>
              )}
              {!loading &&
                pagedRows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap text-xs">
                      {new Date(r.occurred_at).toLocaleString("ko-KR")}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          r.event_type === "booking_cancel_success" ? "default" : "destructive"
                        }
                        className="text-[10px]"
                      >
                        {r.event_type === "booking_cancel_success" ? "성공" : "실패"}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-[11px]">{r.booking_id}</TableCell>
                    <TableCell className="text-xs">{r.was_paid ? "결제완료" : "미결제"}</TableCell>
                    <TableCell className="text-xs">{r.refund_policy ?? "-"}</TableCell>
                    <TableCell className="text-right text-xs">
                      {r.refund_amount != null ? r.refund_amount.toLocaleString() : "-"}
                    </TableCell>
                    <TableCell className="text-right text-xs">{r.duration_ms}</TableCell>
                    <TableCell className="text-xs">{r.source}</TableCell>
                    <TableCell
                      className="text-xs max-w-[240px] truncate"
                      title={r.failure_message ?? ""}
                    >
                      {r.failure_message ?? "-"}
                    </TableCell>
                    <TableCell
                      className="font-mono text-[11px] max-w-[200px] truncate"
                      title={r.idempotency_key ?? ""}
                    >
                      {r.idempotency_key ?? "-"}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </div>
        {!loading && rows.length > PAGE_SIZE && (
          <div className="flex items-center justify-between mt-4 text-xs text-muted-foreground">
            <span>
              {(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, rows.length)} /{" "}
              {rows.length}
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
      </main>
      <SiteFooter />
    </div>
  );
}
