import { CashReview, LateTransfer } from "@/components/cash-review";
import { ReviewShortcut } from "@/components/consult-review-shortcut";
import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { AuthConnectionRetry } from "@/components/support-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ShieldCheck,
  Loader2,
  XCircle,
  Calendar as CalendarIcon,
  Clock,
  User as UserIcon,
  Landmark,
  Receipt,
  Search as SearchIcon,
  X as XIcon,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { WebhookFailuresCard } from "@/components/webhook-failures-card";
import { PaymentSandboxPanel } from "@/components/payment-sandbox-panel";
import { BookingPolicyActions } from "@/components/booking-policy-actions";
import { ReviewModerationPanel } from "@/components/tarotist-reviews";
import { OpsBookingAlerts } from "@/components/ops-booking-alerts";
import { SiteFooter } from "@/components/site-footer";
import { useAppSettingsAuditToast } from "@/hooks/use-app-settings-audit-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { useAdminBookings } from "@/hooks/use-admin-bookings";
import type { AdminBooking } from "@/lib/admin-booking-data";
import { useAdminPaymentSettings } from "@/hooks/use-admin-payment-settings";
import { useAdminTimezoneNotice } from "@/hooks/use-admin-timezone-notice";
import { AdminSettingsTab } from "@/components/admin-settings";
import { useAdminAccess } from "@/hooks/use-admin-access";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [{ title: "관리자 — 다온신타로" }, { name: "robots", content: "noindex,nofollow" }],
  }),
  component: () => <AdminRouteLayout />,
});

const adminSections = [
  {
    label: "예약·고객 지원",
    links: [
      ["/admin/customers", "예약자 관리"],
      ["/admin/settlements", "명세 검토"],
      ["/admin/support", "고객 문의 관리"],
      ["/admin/support-content", "FAQ·공지·정책 관리"],
      ["/admin/account-requests", "회원 탈퇴 신청 검토"],
      ["/admin/inquiry-reports", "일반 문의 신고 관리"],
    ],
  },
  {
    label: "상담사 관리",
    links: [
      ["/admin/onboarding", "입점 심사"],
      ["/admin/publication", "상담사 공개"],
      ["/counselor-profile", "상담사 소개 관리"],
      ["/counselor-alerts", "휴가·알림 관리"],
      ["/counselor-trial-deals", "시험 특가 관리"],
      ["/admin/counselor-coupons", "상담사 쿠폰 관리"],
    ],
  },
  {
    label: "혜택·이벤트",
    links: [
      ["/admin/benefits", "혜택 관리"],
      ["/admin/benefit-gifts", "선물 이력"],
      ["/admin/events", "이벤트 관리"],
      ["/admin/event-invites", "초대 참여 관리"],
    ],
  },
  {
    label: "콘텐츠·커뮤니티",
    links: [
      ["/admin/content", "놀이터 관리"],
      ["/admin/videos", "영상 관리"],
      ["/admin/question-requests", "질문 의뢰 관리"],
      ["/admin/community", "커뮤니티 관리"],
      ["/admin/questions", "Q&A 관리"],
      ["/admin/intent-moderation", "전망·소원 관리"],
      ["/admin/news", "소식 신고 관리"],
      ["/admin/link-reports", "링크 신고 관리"],
    ],
  },
] as const;

const bookingActions = {
  cancel: {
    label: "예약 취소",
    title: "예약을 취소할까요?",
    description:
      "예약이 취소됩니다. 실제 환불은 자동으로 진행되지 않으니 환불 대상과 지급 방법을 확인해 주세요.",
  },
} as const;

export function AdminRouteLayout() {
  const nested = useRouterState({
    select: (state) => state.location.pathname.replace(/\/+$/, "").startsWith("/admin/"),
  });
  return nested ? <AdminChildRoute /> : <AdminPage />;
}

function AdminChildRoute() {
  const { user, loading, error } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    if (!loading && !error && !user) {
      void navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
        replace: true,
      });
    }
  }, [user, loading, error, navigate]);
  if (error) return <AdminConnectionError message={error} />;
  if (loading || !user)
    return (
      <p role="status" className="container mx-auto px-4 py-12">
        로그인 확인 중입니다.
      </p>
    );
  return <Outlet />;
}

function AdminConnectionError({ message }: { message: string }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-2xl space-y-4 px-4 py-12">
        <h1 className="text-2xl font-bold">관리자 로그인 연결 확인</h1>
        <AuthConnectionRetry message={message} />
      </main>
      <SiteFooter />
    </>
  );
}

export function AdminPage() {
  const { user } = useAuth();
  return <AdminAccountPage key={user?.id ?? "signed-out"} />;
}

function AdminAccountPage() {
  const [showPaymentSandbox, setShowPaymentSandbox] = useState(false);
  const [showPolicyActions, setShowPolicyActions] = useState(false);
  const { user, loading: authLoading, error: authError } = useAuth();
  const userId = user?.id;
  const access = useAdminAccess();
  const navigate = useNavigate();

  const checking = access.loading || !userId;
  const isAdmin = access.isAdmin;

  const {
    bookings,
    loading,
    actingId,
    cashRevision,
    refreshCash,
    cancelBooking,
    applyRescheduleDecision,
  } = useAdminBookings(isAdmin ? userId : undefined);
  const payment = useAdminPaymentSettings(isAdmin);
  const [pendingAction, setPendingAction] = useState<{
    booking: AdminBooking;
    type: keyof typeof bookingActions;
  } | null>(null);
  const actionTrigger = useRef<HTMLButtonElement | null>(null);
  const bookingTabs = useRef<HTMLDivElement>(null);

  // 운영 설정 변경 감사 이벤트를 관리자 세션에 실시간 토스트로 알린다.
  useAppSettingsAuditToast(isAdmin);

  // 입금 보고 탭 필터
  const [reportFrom, setReportFrom] = useState<Date | undefined>(undefined);
  const [reportTo, setReportTo] = useState<Date | undefined>(undefined);
  const [reportTarotist, setReportTarotist] = useState<string>("all");
  const [reportStatus, setReportStatus] = useState<string>("all");
  const [reportSearch, setReportSearch] = useState<string>("");
  // 예약일/예약시간 필터 (booking_date / booking_time)
  const [bookingFrom, setBookingFrom] = useState<Date | undefined>(undefined);
  const [bookingTo, setBookingTo] = useState<Date | undefined>(undefined);
  const [timeFrom, setTimeFrom] = useState<string>("");
  const [timeTo, setTimeTo] = useState<string>("");

  // 전체 예약 필터
  const [allFrom, setAllFrom] = useState<Date | undefined>(undefined);
  const [allTo, setAllTo] = useState<Date | undefined>(undefined);
  const [allTarotist, setAllTarotist] = useState<string>("all");
  const [allStatus, setAllStatus] = useState<string>("all");
  const [allSearch, setAllSearch] = useState<string>("");

  useEffect(() => {
    if (!authLoading && !authError && !user)
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
  }, [authLoading, authError, user, navigate]);

  const approveReschedule = (id: string) => applyRescheduleDecision(id, true);
  const rejectReschedule = async (id: string) => {
    if (confirm("이 변경 요청을 반려할까요?")) await applyRescheduleDecision(id, false);
  };

  const reportTime = (b: AdminBooking) => b.deposit_reported_at ?? b.paid_at;
  // NOTE: hooks must run on every render — keep these above the early
  // returns below to satisfy the rules of hooks.
  const reportedAll = useMemo(
    () =>
      [...bookings]
        .filter((b) => !!reportTime(b))
        .sort(
          (a, b) =>
            new Date(reportTime(b) as string).getTime() -
            new Date(reportTime(a) as string).getTime(),
        ),
    [bookings],
  );

  const tarotistOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of bookings) {
      const name = b.tarotists?.name;
      if (name && !map.has(name)) map.set(name, name);
    }
    return Array.from(map.values()).sort();
  }, [bookings]);

  const reported = useMemo(() => {
    const fromTs = reportFrom ? new Date(reportFrom).setHours(0, 0, 0, 0) : null;
    const toTs = reportTo ? new Date(reportTo).setHours(23, 59, 59, 999) : null;
    const q = reportSearch.trim().toLowerCase();
    const toDateKey = (d: Date) => {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const bFrom = bookingFrom ? toDateKey(bookingFrom) : null;
    const bTo = bookingTo ? toDateKey(bookingTo) : null;
    const tFrom = timeFrom || null;
    const tTo = timeTo || null;
    const normTime = (t: string) => {
      if (!t) return "";
      // Normalize "9:00" → "09:00" so lexicographic compare against
      // HH:MM input values from <input type="time"> works correctly.
      const hhmm = t.slice(0, 5);
      const idx = hhmm.indexOf(":");
      if (idx === 1) return `0${hhmm}`;
      return hhmm;
    };
    return reportedAll.filter((b) => {
      if (fromTs !== null) {
        const ts = reportTime(b) ? new Date(reportTime(b) as string).getTime() : 0;
        if (ts < fromTs) return false;
      }
      if (toTs !== null) {
        const ts = reportTime(b) ? new Date(reportTime(b) as string).getTime() : 0;
        if (ts > toTs) return false;
      }
      if (bFrom && b.booking_date < bFrom) return false;
      if (bTo && b.booking_date > bTo) return false;
      if (tFrom && normTime(b.booking_time) < tFrom) return false;
      if (tTo && normTime(b.booking_time) > tTo) return false;
      if (reportTarotist !== "all" && b.tarotists?.name !== reportTarotist) return false;
      if (reportStatus !== "all" && b.status !== reportStatus) return false;
      if (q) {
        const hay = [b.profiles?.display_name ?? "", b.depositor_name ?? "", b.deposit_note ?? ""]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    reportedAll,
    reportFrom,
    reportTo,
    reportTarotist,
    reportStatus,
    reportSearch,
    bookingFrom,
    bookingTo,
    timeFrom,
    timeTo,
  ]);

  if (authError) return <AdminConnectionError message={authError} />;

  if (authLoading || checking) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main className="flex-1 flex items-center justify-center px-4 py-16">
          <div className="text-center max-w-md">
            <ShieldCheck className="h-12 w-12 text-gold mx-auto mb-4 opacity-60" />
            <h1 className="font-display text-2xl font-semibold mb-3">관리자 전용 페이지입니다</h1>
            <p className="text-muted-foreground mb-6">
              이 페이지는 관리자 권한이 있는 계정만 접근할 수 있습니다.
            </p>
            <Button variant="gold" asChild>
              <Link to="/">홈으로</Link>
            </Button>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  const pending = bookings.filter((b) => b.status === "pending_payment");
  const confirmed = bookings.filter((b) => b.status === "confirmed");
  const others = bookings.filter((b) => b.status !== "pending_payment" && b.status !== "confirmed");
  const reschedulePending = bookings.filter((b) => b.reschedule_status === "pending");

  const filteredBookings = (() => {
    const toDateKey = (d: Date) => {
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const bFrom = allFrom ? toDateKey(allFrom) : null;
    const bTo = allTo ? toDateKey(allTo) : null;
    const q = allSearch.trim().toLowerCase();
    return bookings.filter((b) => {
      if (bFrom && b.booking_date < bFrom) return false;
      if (bTo && b.booking_date > bTo) return false;
      if (allTarotist !== "all" && b.tarotists?.name !== allTarotist) return false;
      if (allStatus !== "all" && b.status !== allStatus) return false;
      if (q) {
        const hay = [
          b.profiles?.display_name ?? "",
          b.depositor_name ?? "",
          b.deposit_note ?? "",
          b.tarotists?.name ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  })();

  const allFiltersActive =
    !!allFrom ||
    !!allTo ||
    allTarotist !== "all" ||
    allStatus !== "all" ||
    allSearch.trim().length > 0;

  const resetAllFilters = () => {
    setAllFrom(undefined);
    setAllTo(undefined);
    setAllTarotist("all");
    setAllStatus("all");
    setAllSearch("");
  };
  const reportFiltersActive =
    !!reportFrom ||
    !!reportTo ||
    reportTarotist !== "all" ||
    reportStatus !== "all" ||
    reportSearch.trim().length > 0 ||
    !!bookingFrom ||
    !!bookingTo ||
    timeFrom.length > 0 ||
    timeTo.length > 0;

  const resetReportFilters = () => {
    setReportFrom(undefined);
    setReportTo(undefined);
    setReportTarotist("all");
    setReportStatus("all");
    setReportSearch("");
    setBookingFrom(undefined);
    setBookingTo(undefined);
    setTimeFrom("");
    setTimeTo("");
  };

  const formatDate = (d: string) => {
    const dt = new Date(d);
    const days = ["일", "월", "화", "수", "목", "금", "토"];
    return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${days[dt.getDay()]})`;
  };

  const formatDateTime = (s: string) => {
    const dt = new Date(s);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  };

  const statusLabel = (s: string) => {
    switch (s) {
      case "pending_payment":
        return {
          label: "입금 대기",
          className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
        };
      case "confirmed":
        return {
          label: "확정",
          className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
        };
      case "completed":
        return { label: "완료", className: "bg-muted/40 text-muted-foreground border-border" };
      case "cancelled":
        return {
          label: "취소",
          className: "bg-destructive/15 text-destructive border-destructive/30",
        };
      default:
        return { label: s, className: "bg-muted/40 text-muted-foreground border-border" };
    }
  };

  const renderActions = (booking: AdminBooking) => {
    if (
      userId &&
      booking.status === "cancelled" &&
      !booking.paid_at &&
      booking.payment_environment === "live" &&
      booking.payment_route === "self_report" &&
      booking.price > 0
    ) {
      if (booking.deposit_reported_at)
        return (
          <a className="text-sm underline" href={"#cash-" + booking.id}>
            반환 대조
          </a>
        );
      return <LateTransfer actor={userId} booking={booking} onChange={refreshCash} />;
    }
    if (booking.status !== "pending_payment" && booking.status !== "confirmed") {
      return <span className="text-sm text-muted-foreground">변경 불가</span>;
    }

    return (
      <div
        role="group"
        aria-label={`${booking.profiles?.display_name ?? "예약자"} ${booking.booking_date} ${booking.booking_time.slice(0, 5)} 예약 작업`}
        className="flex flex-wrap items-center justify-end gap-1.5"
      >
        {booking.status === "pending_payment" && booking.deposit_reported_at && (
          <a className="rounded-lg border px-3 py-2 text-sm underline" href={"#cash-" + booking.id}>
            입금 대조
          </a>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          disabled={actingId !== null}
          aria-haspopup="dialog"
          onClick={(e) => {
            actionTrigger.current = e.currentTarget;
            setPendingAction({ booking, type: "cancel" });
          }}
        >
          <XCircle />
          예약 취소
        </Button>
      </div>
    );
  };

  const renderCard = (b: AdminBooking) => {
    return (
      <div key={b.id} className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0 grow basis-60 [overflow-wrap:anywhere]">
            <p className="font-display text-lg font-semibold mb-2">
              {b.tarotists?.name} ({b.tarotists?.title})
            </p>
            <div className="grid sm:grid-cols-2 gap-2 text-sm text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <CalendarIcon className="h-4 w-4 text-gold" />
                {formatDate(b.booking_date)}
              </span>
              <span className="flex items-center gap-1.5">
                <Clock className="h-4 w-4 text-gold" />
                {b.booking_time.slice(0, 5)}
              </span>
              <span>
                {b.party_size}명 · {b.duration_min}분
              </span>
              <span className="flex items-center gap-1.5">
                <UserIcon className="h-4 w-4 text-gold" />
                예약자: {b.profiles?.display_name ?? "—"}
              </span>
              <span className="flex items-center gap-1.5">
                <Landmark className="h-4 w-4 text-gold" />
                입금자: {b.depositor_name ?? "미입력"}
              </span>
            </div>
          </div>
          <div className="ml-auto min-w-0 max-w-full text-right">
            <p className="font-display text-xl font-semibold text-gold">
              {b.price.toLocaleString()}원
            </p>
            <p className="mb-2 mt-1 text-sm">{statusLabel(b.status).label}</p>
            {renderActions(b)}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <OpsBookingAlerts />

      <main className="flex-1 container mx-auto px-4 py-12 max-w-5xl">
        <div className="flex flex-wrap items-center gap-3 mb-8">
          <ShieldCheck className="h-7 w-7 text-gold" />
          <h1 className="font-display text-3xl font-semibold">관리자</h1>
          {userId && <ReviewShortcut actor={userId} />}
        </div>
        {userId && (
          <CashReview key={userId} actor={userId} revision={cashRevision} onChange={refreshCash} />
        )}
        <nav
          aria-label="관리자 메뉴"
          className="mb-6 grid items-start gap-2 sm:grid-cols-2 lg:grid-cols-4"
        >
          {adminSections.map(({ label, links }) => (
            <details key={label} className="rounded-xl border border-gold/20 bg-card/40">
              <summary className="min-h-11 cursor-pointer rounded-xl px-3 py-3 text-sm font-semibold focus-visible:outline-ring">
                {label}
              </summary>
              <ul className="space-y-1 border-t p-2">
                {links.map(([to, text]) => (
                  <li key={to}>
                    <Button variant="ghost" className="w-full justify-start text-left" asChild>
                      <Link to={to}>{text}</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </nav>

        <WebhookFailuresCard />
        <div className="my-5 space-y-3">
          <Button
            variant="outline"
            aria-expanded={showPaymentSandbox}
            onClick={() => setShowPaymentSandbox((v) => !v)}
          >
            격리 결제 테스트 {showPaymentSandbox ? "닫기" : "열기"}
          </Button>
          {showPaymentSandbox && <PaymentSandboxPanel admin />}
        </div>
        <div className="my-5 space-y-3">
          <Button
            variant="outline"
            aria-expanded={showPolicyActions}
            onClick={() => setShowPolicyActions((v) => !v)}
          >
            차액·예외 취소·후기 검토 {showPolicyActions ? "닫기" : "열기"}
          </Button>
          {showPolicyActions && (
            <>
              <BookingPolicyActions admin />
              <ReviewModerationPanel />
              <Button variant="outline" asChild>
                <Link to="/admin/consult-review">선생님 일정·차단 및 제재 이력 확인</Link>
              </Button>
            </>
          )}
        </div>

        <Tabs defaultValue="pending" className="w-full">
          <TabsList
            ref={bookingTabs}
            aria-label="예약 관리 및 계좌 설정"
            className="mb-6 flex h-auto w-full flex-wrap justify-start gap-1 border border-gold/20 bg-card/40 p-1 [&>button]:min-h-11 [&>button]:flex-auto [&>button]:whitespace-normal"
          >
            <TabsTrigger
              value="all"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              전체 예약 ({bookings.length})
            </TabsTrigger>
            <TabsTrigger
              value="pending"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              입금 대기 ({pending.length})
            </TabsTrigger>
            <TabsTrigger
              value="reported"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              입금 보고 ({reportedAll.length})
            </TabsTrigger>
            <TabsTrigger
              value="confirmed"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              확정 ({confirmed.length})
            </TabsTrigger>
            <TabsTrigger
              value="others"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              기타 ({others.length})
            </TabsTrigger>
            <TabsTrigger
              value="reschedule"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              변경 요청 ({reschedulePending.length})
            </TabsTrigger>
            <TabsTrigger
              value="settings"
              className="data-[state=active]:bg-gold/15 data-[state=active]:text-gold px-4"
            >
              계좌 설정
            </TabsTrigger>
          </TabsList>

          <TabsContent value="all" className="space-y-3">
            {loading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : (
              <div className="space-y-4">
                {/* 필터 바 */}
                <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    {/* 검색 */}
                    <div className="min-w-0 basis-[220px] grow">
                      <Label htmlFor="admin-all-search" className="text-xs text-muted-foreground">
                        검색
                      </Label>
                      <div className="relative mt-1.5">
                        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          id="admin-all-search"
                          value={allSearch}
                          onChange={(e) => setAllSearch(e.target.value)}
                          placeholder="예약자명, 입금자명, 메모, 선생님"
                          className="pl-9"
                        />
                      </div>
                    </div>
                    {/* 예약일 시작 */}
                    <div>
                      <Label htmlFor="admin-all-from" className="text-xs text-muted-foreground">
                        예약 시작일
                      </Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            id="admin-all-from"
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !allFrom && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {allFrom ? allFrom.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={allFrom}
                            onSelect={setAllFrom}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>
                    {/* 예약일 종료 */}
                    <div>
                      <Label htmlFor="admin-all-to" className="text-xs text-muted-foreground">
                        예약 종료일
                      </Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            id="admin-all-to"
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !allTo && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {allTo ? allTo.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={allTo}
                            onSelect={setAllTo}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>
                    {/* 타로 선생님 */}
                    <div>
                      <Label htmlFor="admin-all-tarotist" className="text-xs text-muted-foreground">
                        타로 선생님
                      </Label>
                      <Select value={allTarotist} onValueChange={setAllTarotist}>
                        <SelectTrigger id="admin-all-tarotist" className="mt-1.5 w-[160px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          {tarotistOptions.map((name) => (
                            <SelectItem key={name} value={name}>
                              {name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {/* 상태 */}
                    <div>
                      <Label htmlFor="admin-all-status" className="text-xs text-muted-foreground">
                        상태
                      </Label>
                      <Select value={allStatus} onValueChange={setAllStatus}>
                        <SelectTrigger id="admin-all-status" className="mt-1.5 w-[140px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          <SelectItem value="pending_payment">입금 대기</SelectItem>
                          <SelectItem value="confirmed">확정</SelectItem>
                          <SelectItem value="cancelled">취소</SelectItem>
                          <SelectItem value="completed">완료</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {allFiltersActive && (
                      <Button variant="ghost" size="sm" onClick={resetAllFilters}>
                        <XIcon className="h-3.5 w-3.5" />
                        초기화
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    총 {bookings.length}건 중{" "}
                    <span className="text-gold font-medium">{filteredBookings.length}건</span> 표시
                  </p>
                </div>
                {/* 테이블 */}
                {filteredBookings.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-gold/20 p-10 text-center text-muted-foreground">
                    조건에 맞는 예약이 없습니다.
                  </div>
                ) : (
                  <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm overflow-hidden">
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-gold/15">
                            <TableHead>예약자</TableHead>
                            <TableHead>입금자명</TableHead>
                            <TableHead>타로 선생님 / 일정</TableHead>
                            <TableHead className="text-right whitespace-nowrap">금액</TableHead>
                            <TableHead>상태</TableHead>
                            <TableHead className="text-right whitespace-nowrap">작업</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredBookings.map((b) => {
                            const s = statusLabel(b.status);
                            return (
                              <TableRow key={b.id} className="border-gold/10 align-top">
                                <TableCell className="text-sm">
                                  {b.profiles?.display_name ?? "—"}
                                </TableCell>
                                <TableCell className="text-sm font-medium">
                                  {b.depositor_name ?? "미입력"}
                                </TableCell>
                                <TableCell className="text-sm">
                                  <p className="font-medium">{b.tarotists?.name ?? "—"}</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                                  </p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {b.party_size}명 · {b.duration_min}분
                                  </p>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap text-sm text-gold font-semibold">
                                  {b.price.toLocaleString()}원
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={s.className}>
                                    {s.label}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap">
                                  {renderActions(b)}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="pending" className="space-y-3">
            {loading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : pending.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">
                입금 대기 중인 예약이 없습니다.
              </p>
            ) : (
              pending.map((b) => renderCard(b))
            )}
          </TabsContent>

          <TabsContent value="reported">
            {loading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : reportedAll.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">
                아직 입금 완료 보고가 없습니다.
              </p>
            ) : (
              <div className="space-y-4">
                {/* 필터 바 */}
                <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    {/* 검색 */}
                    <div className="min-w-0 basis-[220px] grow">
                      <Label
                        htmlFor="admin-report-search"
                        className="text-xs text-muted-foreground"
                      >
                        검색
                      </Label>
                      <div className="relative mt-1.5">
                        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          id="admin-report-search"
                          value={reportSearch}
                          onChange={(e) => setReportSearch(e.target.value)}
                          placeholder="예약자명, 입금자명, 메모"
                          className="pl-9"
                        />
                      </div>
                    </div>

                    {/* 시작일 */}
                    <div>
                      <Label htmlFor="admin-report-from" className="text-xs text-muted-foreground">
                        보고 시작일
                      </Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            id="admin-report-from"
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !reportFrom && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {reportFrom ? reportFrom.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={reportFrom}
                            onSelect={setReportFrom}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 종료일 */}
                    <div>
                      <Label htmlFor="admin-report-to" className="text-xs text-muted-foreground">
                        보고 종료일
                      </Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            id="admin-report-to"
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !reportTo && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {reportTo ? reportTo.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={reportTo}
                            onSelect={setReportTo}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 타로 선생님 */}
                    <div>
                      <Label
                        htmlFor="admin-report-tarotist"
                        className="text-xs text-muted-foreground"
                      >
                        타로 선생님
                      </Label>
                      <Select value={reportTarotist} onValueChange={setReportTarotist}>
                        <SelectTrigger id="admin-report-tarotist" className="mt-1.5 w-[160px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          {tarotistOptions.map((name) => (
                            <SelectItem key={name} value={name}>
                              {name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* 예약일 시작 */}
                    <div>
                      <Label htmlFor="admin-booking-from" className="text-xs text-muted-foreground">
                        예약 시작일
                      </Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            id="admin-booking-from"
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !bookingFrom && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {bookingFrom ? bookingFrom.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={bookingFrom}
                            onSelect={setBookingFrom}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 예약일 종료 */}
                    <div>
                      <Label htmlFor="admin-booking-to" className="text-xs text-muted-foreground">
                        예약 종료일
                      </Label>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            id="admin-booking-to"
                            variant="outline"
                            className={cn(
                              "mt-1.5 w-[160px] justify-start font-normal",
                              !bookingTo && "text-muted-foreground",
                            )}
                          >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {bookingTo ? bookingTo.toLocaleDateString("ko-KR") : "전체"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={bookingTo}
                            onSelect={setBookingTo}
                            initialFocus
                            className={cn("p-3 pointer-events-auto")}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>

                    {/* 예약 시간 범위 */}
                    <div>
                      <Label htmlFor="admin-time-from" className="text-xs text-muted-foreground">
                        예약 시작시간
                      </Label>
                      <Input
                        id="admin-time-from"
                        type="time"
                        value={timeFrom}
                        onChange={(e) => setTimeFrom(e.target.value)}
                        className="mt-1.5 w-[130px]"
                      />
                    </div>
                    <div>
                      <Label htmlFor="admin-time-to" className="text-xs text-muted-foreground">
                        예약 종료시간
                      </Label>
                      <Input
                        id="admin-time-to"
                        type="time"
                        value={timeTo}
                        onChange={(e) => setTimeTo(e.target.value)}
                        className="mt-1.5 w-[130px]"
                      />
                    </div>

                    {/* 상태 */}
                    <div>
                      <Label
                        htmlFor="admin-report-status"
                        className="text-xs text-muted-foreground"
                      >
                        상태
                      </Label>
                      <Select value={reportStatus} onValueChange={setReportStatus}>
                        <SelectTrigger id="admin-report-status" className="mt-1.5 w-[140px]">
                          <SelectValue placeholder="전체" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">전체</SelectItem>
                          <SelectItem value="pending_payment">입금 대기</SelectItem>
                          <SelectItem value="confirmed">확정</SelectItem>
                          <SelectItem value="cancelled">취소</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {reportFiltersActive && (
                      <Button variant="ghost" size="sm" onClick={resetReportFilters}>
                        <XIcon className="h-3.5 w-3.5" />
                        초기화
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    총 {reportedAll.length}건 중{" "}
                    <span className="text-gold font-medium">{reported.length}건</span> 표시
                  </p>
                  <TimezoneNoticeToggle />
                </div>

                {/* 표 */}
                {reported.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-gold/20 p-10 text-center text-muted-foreground">
                    조건에 맞는 입금 보고가 없습니다.
                  </div>
                ) : (
                  <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm overflow-hidden">
                    <div className="flex items-center gap-2 px-5 py-3 border-b border-gold/15">
                      <Receipt className="h-4 w-4 text-gold" />
                      <p className="text-sm font-medium">사용자가 입금 완료를 보고한 예약 목록</p>
                    </div>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-gold/15">
                            <TableHead className="whitespace-nowrap">보고 시각</TableHead>
                            <TableHead>예약자</TableHead>
                            <TableHead>입금자명</TableHead>
                            <TableHead>타로 선생님 / 일정</TableHead>
                            <TableHead className="text-right whitespace-nowrap">금액</TableHead>
                            <TableHead>입금 메모</TableHead>
                            <TableHead className="whitespace-nowrap">상태</TableHead>
                            <TableHead className="text-right whitespace-nowrap">작업</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {reported.map((b) => {
                            const s = statusLabel(b.status);
                            return (
                              <TableRow key={b.id} className="border-gold/10 align-top">
                                <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                                  {reportTime(b) ? formatDateTime(reportTime(b) as string) : "—"}
                                </TableCell>
                                <TableCell className="text-sm">
                                  {b.profiles?.display_name ?? "—"}
                                </TableCell>
                                <TableCell className="text-sm font-medium">
                                  {b.depositor_name ?? "미입력"}
                                </TableCell>
                                <TableCell className="text-sm">
                                  <p className="font-medium">{b.tarotists?.name ?? "—"}</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                                  </p>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {b.party_size}명 · {b.duration_min}분
                                  </p>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap text-sm text-gold font-semibold">
                                  {b.price.toLocaleString()}원
                                </TableCell>
                                <TableCell className="text-sm max-w-[260px]">
                                  {b.deposit_note ? (
                                    <p className="whitespace-pre-line text-muted-foreground">
                                      {b.deposit_note}
                                    </p>
                                  ) : (
                                    <span className="text-muted-foreground/60">—</span>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={s.className}>
                                    {s.label}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right whitespace-nowrap">
                                  {renderActions(b)}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="confirmed" className="space-y-3">
            {confirmed.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">확정된 예약이 없습니다.</p>
            ) : (
              confirmed.map((b) => renderCard(b))
            )}
          </TabsContent>

          <TabsContent value="others" className="space-y-3">
            {others.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">기타 상태 예약이 없습니다.</p>
            ) : (
              others.map((b) => renderCard(b))
            )}
          </TabsContent>

          <TabsContent value="reschedule" className="space-y-3">
            {reschedulePending.length === 0 ? (
              <p className="text-muted-foreground text-center py-10">
                대기 중인 변경 요청이 없습니다.
              </p>
            ) : (
              reschedulePending.map((b) => (
                <div
                  key={b.id}
                  className="rounded-2xl border border-blue-500/30 bg-card/40 backdrop-blur-sm p-5"
                >
                  <div className="flex items-start justify-between flex-wrap gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-xs px-2 py-0.5 rounded-md border bg-blue-500/15 text-blue-300 border-blue-500/40">
                          변경 요청 대기
                        </span>
                        {b.reschedule_requested_at && (
                          <span className="text-xs text-muted-foreground">
                            요청일 {new Date(b.reschedule_requested_at).toLocaleString("ko-KR")}
                          </span>
                        )}
                      </div>
                      <p className="font-display text-base font-semibold mb-1">
                        {b.profiles?.display_name ?? "익명"} · {b.tarotists?.name}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        현재 예약: {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {b.party_size}명 · {b.duration_min}분 · {b.price.toLocaleString()}원
                      </p>
                      <p className="text-sm text-blue-300 mt-1">
                        요청 시간:{" "}
                        {b.pending_reschedule_date && formatDate(b.pending_reschedule_date)} ·{" "}
                        {b.pending_reschedule_time?.slice(0, 5)}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="gold"
                        size="sm"
                        onClick={() => approveReschedule(b.id)}
                        disabled={actingId === b.id}
                      >
                        {actingId === b.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        승인
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => rejectReschedule(b.id)}
                        disabled={actingId === b.id}
                        className="text-destructive hover:text-destructive"
                      >
                        반려
                      </Button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </TabsContent>

          {userId && <AdminSettingsTab userId={userId} payment={payment} />}
        </Tabs>
      </main>

      <SiteFooter />
      <AlertDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open && !actingId) setPendingAction(null);
        }}
      >
        <AlertDialogContent
          className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl [overflow-wrap:anywhere]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = actionTrigger.current;
            if (trigger?.isConnected && !trigger.disabled) trigger.focus();
            else bookingTabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
          }}
        >
          {pendingAction && (
            <AlertDialogHeader>
              <AlertDialogTitle>{bookingActions[pendingAction.type].title}</AlertDialogTitle>
              <AlertDialogDescription className="space-y-2">
                <span className="block rounded-lg bg-muted p-3 text-foreground">
                  예약자 {pendingAction.booking.profiles?.display_name ?? "미입력"} · 입금자{" "}
                  {pendingAction.booking.depositor_name || "미입력"}
                  <br />
                  {pendingAction.booking.tarotists?.name ?? "상담사 미입력"} ·{" "}
                  {pendingAction.booking.booking_date}{" "}
                  {pendingAction.booking.booking_time.slice(0, 5)}
                  <br />
                  {pendingAction.booking.price.toLocaleString("ko-KR")}원 · 현재{" "}
                  {statusLabel(pendingAction.booking.status).label}
                </span>
                <span className="block">{bookingActions[pendingAction.type].description}</span>
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actingId !== null}>돌아가기</AlertDialogCancel>
            <AlertDialogAction
              disabled={actingId !== null}
              aria-busy={actingId !== null}
              className={
                pendingAction?.type === "cancel"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              onClick={async (e) => {
                e.preventDefault();
                if (!pendingAction || actingId) return;
                await cancelBooking(pendingAction.booking.id);
                setPendingAction(null);
              }}
            >
              {actingId !== null && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              {actingId !== null
                ? "처리 중…"
                : pendingAction && bookingActions[pendingAction.type].label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function TimezoneNotice() {
  const [info, setInfo] = useState<{ tz: string; offset: string; example: string } | null>(null);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "(알 수 없음)";
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMin);
    const hh = String(Math.floor(abs / 60)).padStart(2, "0");
    const mm = String(abs % 60).padStart(2, "0");
    const offset = `UTC${sign}${hh}:${mm}`;

    // 예시: 로컬 자정에 해당하는 UTC 시각 (오늘 0시 → UTC)
    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const utcStr = localMidnight.toISOString().replace(".000Z", "Z");
    const localStr = `${localMidnight.getFullYear()}-${String(localMidnight.getMonth() + 1).padStart(2, "0")}-${String(localMidnight.getDate()).padStart(2, "0")} 00:00`;
    const example = `예: 현지 ${localStr} (하루 시작) = UTC ${utcStr}`;

    setInfo({ tz, offset, example });
  }, []);

  if (!info) return null;
  return (
    <p className="text-xs text-muted-foreground">
      현재 브라우저 시간대: <span className="font-medium">{info.tz}</span> ({info.offset}) ·{" "}
      {info.example}
    </p>
  );
}

function TimezoneNoticeToggle() {
  const {
    open,
    setOpen,
    saveAsDefault,
    resetDefault,
    savingDefault,
    isDefault,
    isAlreadyInitialDefault,
  } = useAdminTimezoneNotice();
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          aria-expanded={open}
        >
          {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          날짜 필터 시간대 안내 {open ? "숨기기" : "보기"}
        </button>
        {open && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={saveAsDefault}
              disabled={savingDefault || isDefault}
              className="text-xs text-gold hover:underline disabled:text-muted-foreground disabled:no-underline disabled:cursor-not-allowed"
              aria-label="현재 펼침 상태를 기본값으로 저장"
            >
              {isDefault
                ? `현재 기본값: ${open ? "펼침" : "접힘"}`
                : savingDefault
                  ? "저장 중…"
                  : `기본값을 "${open ? "펼침" : "접힘"}"으로 저장`}
            </button>
            <button
              type="button"
              onClick={resetDefault}
              disabled={savingDefault || isAlreadyInitialDefault}
              className="text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
              aria-label="시간대 안내 기본값을 초기(접힘) 상태로 되돌리기"
            >
              기본값 초기화
            </button>
          </div>
        )}
      </div>
      {open && (
        <div className="space-y-1 pl-4 border-l border-gold/20">
          <p className="text-xs text-muted-foreground">
            ※ 날짜 필터는 보고 있는 기기의 로컬 시간대(현지 날짜) 기준으로 적용됩니다.
          </p>
          <TimezoneNotice />
        </div>
      )}
    </div>
  );
}
