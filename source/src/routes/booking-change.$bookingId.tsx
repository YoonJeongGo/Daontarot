import { depositReview } from "@/lib/deposit-review";
import { DepositReviewNotice } from "@/components/deposit-review-notice";
import { createFileRoute, Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { REFUND_TIMING_NOTICE } from "@/lib/refund-notice";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Calendar as CalendarIcon,
  Loader2,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  History,
  RefreshCw,
} from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { formatBookingDate } from "@/lib/format-booking-date";
import { supportDocumentReturn } from "@/lib/support-document-navigation";
import {
  cancelAccountBooking,
  loadBookingForChange,
  type BookingForChange as Booking,
} from "@/lib/account-bookings";
import { alreadyRequested, rescheduleErrorMessage } from "@/lib/customer-reschedule";
import { saveReschedule, withdrawReschedule, checkReschedulePrice } from "@/lib/reschedule-data";
import { useRescheduleCalendar } from "@/hooks/use-reschedule-calendar";
import { RescheduleCalendar } from "@/components/reschedule-calendar";
import {
  RescheduleBookingSummary,
  RescheduleHistory,
} from "@/components/reschedule-booking-summary";
import { OfflineBanner } from "@/components/reschedule-connection";

// Keep the booking, selected slot and confirmation dialog in their existing tab.
// FAQ navigation reuses the public document route without exposing booking IDs.
const BOOKING_FAQ_HREF = supportDocumentReturn("/help", {
  query: "",
  page: 1,
  purpose: "booking",
});

/**
 * 예약 취소 후 백그라운드에서 예약 정보를 재조회하는 지연 시간(ms).
 * 서버 반영/이메일 트리거 지연을 보정하기 위한 폴링 시점들이다.
 */
const POST_CANCEL_RELOAD_DELAYS_MS = [1500, 4000, 8000];

export const Route = createFileRoute("/booking-change/$bookingId")({
  head: () => ({
    meta: [
      { title: "상담시간 변경 — 다온신타로" },
      {
        name: "description",
        content: "예약하신 상담 일정을 원하는 시간으로 변경 요청하세요.",
      },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { tab?: "change" | "history" } => ({
    // 알 수 없는 값이 들어오면 안전하게 'change' 탭으로 폴백한다.
    tab: search.tab === "history" ? "history" : "change",
  }),
  component: BookingChangePage,
});

// 결제 상태 라벨 (토스트 메시지 일관성용)
const paymentStatusLabel = (b: Booking): string => {
  const pending = depositReview(b);
  if (pending) return pending;
  if (b.status === "confirmed") return "결제 완료";
  if (b.status === "completed") return "상담 완료";
  if (b.status === "cancelled") return "취소됨";
  return b.paid_at ? "입금 확인 중" : "입금 대기";
};

// 자동 재조회로 결제 관련 상태가 바뀐 경우에만 토스트로 알린다.
const notifyPaymentStatusChange = (prev: Booking, next: Booking) => {
  const prevLabel = paymentStatusLabel(prev);
  const nextLabel = paymentStatusLabel(next);
  const statusChanged = prevLabel !== nextLabel;
  const paidNow = !prev.paid_at && !!next.paid_at;
  if (!statusChanged && !paidNow) return;
  const description =
    next.paid_at && next.paid_at !== prev.paid_at
      ? `결제일시: ${new Date(next.paid_at).toLocaleString("ko-KR", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}`
      : `이전: ${prevLabel}`;
  if (next.status === "confirmed" || next.status === "completed") {
    toast.success(`결제 상태가 '${nextLabel}'(으)로 업데이트되었습니다`, {
      description,
    });
  } else if (next.status === "cancelled") {
    toast.error(`결제 상태가 '${nextLabel}'(으)로 변경되었습니다`, {
      description,
    });
  } else {
    toast(`결제 상태: ${nextLabel}`, { description });
  }
};

// 변경 승인(reschedule) 상태가 pending → approved/rejected 로 전환된 경우
// 사용자에게 토스트로 알린다. 화면의 안내 문구는 booking 상태가 갱신되며
// 자동으로 다시 렌더되어 최신 값으로 반영된다.
const notifyRescheduleStatusChange = (prev: Booking, next: Booking) => {
  const wasPending = prev.reschedule_status === "pending";
  const changed = prev.reschedule_status !== next.reschedule_status;
  if (!wasPending || !changed) return;
  if (next.reschedule_status === "approved") {
    const dateLabel = next.booking_date ? formatBookingDate(next.booking_date) : "";
    const timeLabel = (next.booking_time ?? "").slice(0, 5);
    toast.success("변경 승인 요청이 승인되었습니다", {
      description:
        dateLabel && timeLabel
          ? `새 예약 일시: ${dateLabel} · ${timeLabel}`
          : "새 예약 시간이 반영되었습니다.",
    });
  } else if (next.reschedule_status === "rejected") {
    toast.error("변경 승인 요청이 반려되었습니다", {
      description: "다른 시간으로 다시 요청해 주세요.",
    });
  }
};

function BookingChangePage() {
  const { bookingId } = useParams({ from: "/booking-change/$bookingId" });
  const { user } = useAuth();
  // Clear only the obsolete account/booking view, never stored records. Token
  // refreshes and ordinary renders keep the same key, draft and DOM/scroll.
  return <BookingChangeContent key={`${user?.id ?? "anonymous"}:${bookingId}`} />;
}

function BookingChangeContent() {
  const { bookingId } = useParams({ from: "/booking-change/$bookingId" });
  const search = useSearch({ from: "/booking-change/$bookingId" });
  const activeTab: "change" | "history" = search.tab === "history" ? "history" : "change";
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const [booking, setBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(true);
  const calendar = useRescheduleCalendar(booking);
  const { selectedDate, selectedTime, selectedProblem } = calendar;
  const [submitting, setSubmitting] = useState(false);
  // submit() 동시 호출(연타/이중 클릭) 차단용 동기 가드.
  // setSubmitting 은 다음 렌더에서야 disabled 가 반영되므로,
  // 같은 틱에 들어온 추가 호출은 ref 로 즉시 막아야 한다.
  const submittingRef = useRef(false);
  // 예약 변경/취소 확인 모달 상태와 정책 동의 여부
  const [confirmChangeOpen, setConfirmChangeOpen] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [agreeChange, setAgreeChange] = useState(false);
  const [agreeCancel, setAgreeCancel] = useState(false);
  // 취소 직후 화면에서 자동으로 최신 예약 정보를 다시 불러오기 위한 트리거
  const [cancelledAt, setCancelledAt] = useState<number | null>(null);
  // 자동 재조회(폴링) 진행 중 표시 — 화면 깜빡임 없이 작은 갱신 배지를 보여주기 위함
  const [refreshing, setRefreshing] = useState(false);

  // 인증 확인
  useEffect(() => {
    if (!authLoading && !user)
      navigate({
        to: "/login",
        search: { redirectTo: window.location.pathname + window.location.search },
      });
  }, [authLoading, user, navigate]);

  // 예약 로드 (취소 등 상태 변경 후 재호출 가능하도록 함수 분리)
  const reloadBooking = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!user || !active.current) return null;
      if (opts?.silent) setRefreshing(true);
      const { data, error } = await loadBookingForChange(bookingId);
      if (!active.current) return null;
      if (error || !data) {
        if (!opts?.silent) {
          toast.error("예약을 찾을 수 없습니다");
          navigate({ to: "/mypage" });
        }
        if (opts?.silent) setRefreshing(false);
        return null;
      }
      if (data.user_id !== user.id) {
        if (!opts?.silent) {
          toast.error("이 예약에 접근할 수 없습니다");
          navigate({ to: "/mypage" });
        }
        if (opts?.silent) setRefreshing(false);
        return null;
      }
      const next = data;
      // 자동 재조회로 결제 상태가 바뀐 경우 토스트로 안내한다.
      if (opts?.silent) {
        setBooking((prev) => {
          if (prev) {
            notifyPaymentStatusChange(prev, next);
            notifyRescheduleStatusChange(prev, next);
          }
          return next;
        });
      } else {
        setBooking(next);
      }
      setLoading(false);
      if (opts?.silent) setRefreshing(false);
      return next;
    },
    [user, bookingId, navigate],
  );

  useEffect(() => {
    if (!user) return;
    reloadBooking();
  }, [user, reloadBooking]);

  // pending 상태인 동안 주기적으로 booking 자동 재조회 → 승인/반려 즉시 반영
  useEffect(() => {
    if (!user) return;
    if (booking?.reschedule_status !== "pending") return;

    let cancelled = false;
    const POLL_MS = 10000;

    const tick = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) return;
      void reloadBooking({ silent: true });
    };

    const intervalId = window.setInterval(tick, POLL_MS);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user, booking?.reschedule_status, reloadBooking]);

  const formatDate = (d: string) => formatBookingDate(d);

  const canChange =
    booking && (booking.status === "pending_payment" || booking.status === "confirmed");

  // 결제가 완료된(confirmed) 예약은 관리자 승인이 필요한 변경 요청으로 처리합니다.
  const requiresApproval = booking?.status === "confirmed";
  const hasPendingRequest = !!booking && booking.reschedule_status === "pending";

  const problem = selectedProblem();

  const submit = async () => {
    if (!booking || !selectedDate || !selectedTime) return;
    // 동시 호출 방지: setSubmitting 의 React 렌더 갱신 전에 들어온
    // 추가 호출(연타/이중 클릭/이벤트 큐)을 동기 ref 로 즉시 차단한다.
    if (submittingRef.current) return;
    // Revalidate when the dialog is confirmed. Time may have passed since render.
    const issue = selectedProblem();
    if (issue) {
      if (issue === "invalid") {
        toast.error("유효하지 않은 예약 날짜입니다", {
          description: "달력에서 날짜를 다시 선택해 주세요.",
        });
      } else if (issue !== "missing") {
        toast.error(
          {
            past: "지난 시간은 선택할 수 없습니다",
            unavailable: "선택할 수 없는 시간입니다",
            booked: "이미 예약된 시간입니다",
            same: "기존 예약과 동일한 시간입니다",
          }[issue],
        );
      }
      return;
    }
    if (alreadyRequested(booking, selectedDate, selectedTime)) {
      const pendingDateLabel = formatDate(selectedDate);
      const pendingTimeLabel = (booking.pending_reschedule_time ?? "").slice(0, 5);
      toast.success("이미 동일한 변경 승인 요청이 접수되어 있어 추가로 생성하지 않았습니다.", {
        description: `현재 상태: 승인 대기 중 · 변경 예정 일시: ${pendingDateLabel} · ${pendingTimeLabel}. 관리자 확인을 기다려 주세요.`,
      });
      navigate({ to: "/mypage" });
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const changed = await checkReschedulePrice(booking);
      if (!active.current) return;
      if (changed) {
        // 차액 입금·환불 정책은 미확정이다. 기존 입금/확정/변경요청을 보존하고
        // 운영자 확인 전에는 새 시간이나 금액을 자동 적용하지 않는다.
        toast.error(
          "현재 요금이 예약 금액과 달라 자동 변경할 수 없어요. 기존 결제 내역은 유지되며, 운영자에게 문의해 주세요.",
        );
        return;
      }

      const { error } = await saveReschedule(booking, selectedDate, selectedTime);
      if (!active.current) return;
      if (error) {
        toast.error(rescheduleErrorMessage(error.message, "변경에 실패했어요"));
        return;
      }
      toast.success(
        requiresApproval
          ? "변경 요청이 접수되었습니다. 관리자 확인 후 반영됩니다."
          : "상담시간이 변경되었습니다",
      );
      navigate({ to: "/mypage" });
    } finally {
      submittingRef.current = false;
      if (active.current) setSubmitting(false);
    }
  };

  const cancelRequest = async () => {
    if (!booking) return;
    setSubmitting(true);
    const { error } = await withdrawReschedule(booking.id);
    if (!active.current) return;
    setSubmitting(false);
    if (error) {
      toast.error("요청 취소에 실패했어요");
      return;
    }
    toast.success("변경 요청이 취소되었습니다");
    navigate({ to: "/mypage" });
  };

  // 예약 자체를 취소(상태를 cancelled로 변경)한다. 정책 동의 후 실행.
  const cancelBooking = async () => {
    if (!booking || !user) return;
    setSubmitting(true);
    try {
      await cancelAccountBooking(user.id, booking.id);
      if (!active.current) return;
      toast.success("예약이 취소되었습니다");
      // 현재 화면의 예약 정보를 즉시 갱신하고, 일정 시간 동안
      // 자동으로 한 번 더 다시 불러와 최신 취소 상태가 보이도록 한다.
      await reloadBooking({ silent: true });
      if (!active.current) return;
      setConfirmCancelOpen(false);
      setAgreeCancel(false);
      setCancelledAt(Date.now());
    } catch (e) {
      if (!active.current) return;
      // 네트워크 단절 등 예외 상황에서도 UI가 멈추지 않도록 처리한다.
      const message = e instanceof Error ? e.message : String(e);
      toast.error("예약 취소 중 오류가 발생했어요", {
        description: message || "잠시 후 다시 시도해 주세요.",
      });
    } finally {
      // 어떤 경로로 종료되든 로딩 상태를 반드시 해제한다.
      setSubmitting(false);
    }
  };

  // 취소 후 일정 시간 동안 백그라운드에서 자동으로 예약 정보를 재조회한다.
  // (서버 반영 지연/이메일 트리거 등으로 상태가 약간 늦게 바뀌는 경우 대비)
  useEffect(() => {
    if (!cancelledAt) return;
    const timers = POST_CANCEL_RELOAD_DELAYS_MS.map((ms) =>
      setTimeout(() => {
        void reloadBooking({ silent: true });
      }, ms),
    );
    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [cancelledAt, reloadBooking]);

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  if (!booking) return null;
  if (depositReview(booking))
    return (
      <div>
        <SiteHeader />
        <main className="container mx-auto max-w-xl space-y-4 px-4 py-8">
          <h1 className="text-xl font-semibold">입금 확인 중에는 예약을 변경할 수 없어요</h1>
          <DepositReviewNotice flagged={!!booking.deposit_flagged_at} />
          <Button variant="outline" asChild>
            <Link to="/mypage">내 예약 보기</Link>
          </Button>
        </main>
      </div>
    );
  if (booking.is_instant)
    return (
      <div>
        <SiteHeader />
        <main className="container mx-auto space-y-4 px-4 py-8">
          <h1>실시간 상담은 예약 시간을 바꿀 수 없어요.</h1>
          <Button asChild>
            <Link to="/instant">신청 현황 보기</Link>
          </Button>
        </main>
      </div>
    );

  return (
    <div className="min-h-screen flex flex-col">
      <OfflineBanner isOnline={calendar.isOnline} />
      <SiteHeader />
      <main className="flex-1 container mx-auto px-4 py-12 max-w-3xl">
        <Button variant="ghost" size="sm" asChild className="mb-4">
          <Link to="/mypage">
            <ArrowLeft className="h-4 w-4" />
            마이페이지로
          </Link>
        </Button>

        <div className="mb-8">
          <p className="text-xs tracking-[0.3em] text-gold mb-3">RESCHEDULE</p>
          <h1 className="font-display text-3xl md:text-4xl font-semibold mb-2">상담시간 변경</h1>
          <p className="text-muted-foreground text-sm">
            결제 후에도 원하는 시간으로 변경 요청할 수 있습니다.
          </p>
        </div>

        <RescheduleBookingSummary
          booking={booking}
          refreshing={refreshing}
          paymentLabel={paymentStatusLabel(booking)}
        />

        <Tabs
          value={activeTab}
          onValueChange={(v) =>
            navigate({
              to: "/booking-change/$bookingId",
              params: { bookingId },
              search: { tab: v as "change" | "history" },
              replace: true,
            })
          }
          className="w-full"
        >
          <TabsList className="bg-card/40 border border-gold/20 h-11 p-1 mb-6">
            <TabsTrigger value="change" className="gap-1.5">
              <CalendarIcon className="h-3.5 w-3.5" />
              시간 변경
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-1.5">
              <History className="h-3.5 w-3.5" />
              변경 내역
            </TabsTrigger>
          </TabsList>

          <TabsContent value="history" className="mt-0 space-y-4">
            <RescheduleHistory booking={booking} />
          </TabsContent>

          <TabsContent value="change" className="mt-0">
            {!canChange ? (
              <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5 flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-destructive mb-1">변경할 수 없는 예약입니다</p>
                  <p className="text-sm text-muted-foreground">
                    완료되었거나 취소된 예약은 시간을 변경할 수 없습니다.
                  </p>
                </div>
              </div>
            ) : (
              <>
                {/* 진행 중인 변경 요청 표시 */}
                {hasPendingRequest && (
                  <section className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-5 mb-6">
                    <p className="text-xs text-blue-300 mb-2 tracking-wider">변경 요청 대기 중</p>
                    <p className="text-sm text-foreground mb-3">
                      요청 시간:{" "}
                      <span className="font-medium">
                        {booking.pending_reschedule_date &&
                          formatDate(booking.pending_reschedule_date)}{" "}
                        · {booking.pending_reschedule_time?.slice(0, 5)}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground mb-3">
                      관리자 확인 후 새 시간으로 반영됩니다. 새 시간으로 다시 요청하면 기존 요청이
                      갱신됩니다.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={cancelRequest}
                        disabled={submitting}
                      >
                        요청 취소
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          const next = await reloadBooking({ silent: true });
                          if (next) {
                            if (
                              next.reschedule_status === "pending" &&
                              next.pending_reschedule_date &&
                              next.pending_reschedule_time
                            ) {
                              toast.success("최신 변경 승인 상태를 불러왔습니다", {
                                description: `현재 상태: 승인 대기 중 · 변경 예정 일시: ${formatDate(
                                  next.pending_reschedule_date,
                                )} · ${next.pending_reschedule_time.slice(0, 5)}`,
                              });
                            } else {
                              toast.success("최신 변경 승인 상태를 불러왔습니다");
                            }
                          }
                        }}
                        disabled={submitting || refreshing}
                        data-approval-refresh
                        aria-label="변경 승인 상태 새로고침"
                      >
                        {refreshing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <RefreshCw className="h-4 w-4" />
                        )}
                        상태 새로고침
                      </Button>
                    </div>
                  </section>
                )}

                {booking.reschedule_status === "rejected" && (
                  <section className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5 mb-6">
                    <p className="text-xs text-destructive mb-1 tracking-wider">
                      최근 변경 요청이 반려되었습니다
                    </p>
                    <p className="text-sm text-muted-foreground">
                      다른 시간으로 다시 요청해주세요.
                    </p>
                  </section>
                )}

                <RescheduleCalendar calendar={calendar} faqHref={BOOKING_FAQ_HREF} />

                {/* 변경 승인 상태별 안내 + 제출 버튼 */}
                {(() => {
                  // 변경 승인 상태별 안내 문구와 버튼 라벨/색상을 결정한다.
                  // - 결제 전(즉시 반영): 변경 승인 절차 없음
                  // - 결제 완료(승인 필요): pending(대기) / approved(승인) / rejected(반려) / null(첫 요청)
                  const approvalState: "none" | "idle" | "pending" | "approved" | "rejected" =
                    !requiresApproval
                      ? "none"
                      : booking.reschedule_status === "pending"
                        ? "pending"
                        : booking.reschedule_status === "approved"
                          ? "approved"
                          : booking.reschedule_status === "rejected"
                            ? "rejected"
                            : "idle";

                  const guidance: Record<typeof approvalState, { tone: string; text: string }> = {
                    none: {
                      tone: "bg-mystic/10 border-mystic/20 text-muted-foreground",
                      text: "상담 24시간 전까지 무료로 변경할 수 있습니다. 결제는 그대로 유지되며, 변경 즉시 새 시간으로 적용됩니다.",
                    },
                    idle: {
                      tone: "bg-mystic/10 border-mystic/20 text-muted-foreground",
                      text: "결제 완료된 예약의 시간 변경은 관리자의 변경 승인이 필요합니다. 처리 상태는 이 화면에서 확인해주세요.",
                    },
                    pending: {
                      tone: "bg-blue-500/10 border-blue-500/30 text-blue-200",
                      text: "변경 승인 대기 중인 변경 요청이 있습니다. 새 시간을 선택해 다시 보내면 기존 요청이 갱신됩니다.",
                    },
                    approved: {
                      tone: "bg-emerald-500/10 border-emerald-500/30 text-emerald-200",
                      text: "직전 변경 요청이 승인되어 새 시간으로 반영되었습니다. 추가 변경이 필요하면 다시 요청해주세요.",
                    },
                    rejected: {
                      tone: "bg-destructive/10 border-destructive/30 text-destructive",
                      text: "직전 변경 요청이 반려되었습니다. 다른 시간을 선택해 다시 변경 승인 요청을 보내주세요.",
                    },
                  };

                  const buttonLabel: Record<typeof approvalState, string> = {
                    none: "변경 저장",
                    idle: "변경 승인 요청 보내기",
                    pending: "변경 승인 요청 갱신하기",
                    approved: "새 변경 승인 요청 보내기",
                    rejected: "변경 승인 다시 요청하기",
                  };

                  const buttonVariant: "gold" | "outline" =
                    approvalState === "approved" ? "outline" : "gold";

                  const g = guidance[approvalState];

                  return (
                    <>
                      {/* 변경 승인 단계 요약: 요약 / 금액 / 확정 — 시간 선택과 변경 승인를 한 화면에서 보여준다 */}
                      <section
                        aria-label="변경 승인 단계 요약"
                        data-summary-step
                        className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-4"
                      >
                        <div className="flex items-center justify-between mb-4">
                          <p className="text-xs tracking-[0.25em] text-gold">CHECKOUT</p>
                          <span className="text-[11px] text-muted-foreground">
                            시간 선택 → 변경 승인 확정
                          </span>
                        </div>

                        <ol className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
                          {/* 1단계: 변경 요약 (전 → 후) */}
                          <li className="rounded-xl border border-border bg-background/40 p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gold/20 text-gold text-[11px] font-semibold">
                                1
                              </span>
                              <span className="text-xs text-muted-foreground">요약</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">변경 전</p>
                            <p className="text-sm font-medium mb-2">
                              {formatDate(booking.booking_date)} ·{" "}
                              {booking.booking_time.slice(0, 5)}
                            </p>
                            <p className="text-[11px] text-muted-foreground">변경 후</p>
                            <p
                              className="text-sm font-semibold text-gold"
                              data-summary-after
                              aria-live="polite"
                              aria-atomic="true"
                            >
                              {selectedDate && selectedTime
                                ? `${formatDate(selectedDate)} · ${selectedTime}`
                                : "시간을 선택해 주세요"}
                            </p>
                          </li>

                          {/* 2단계: 결제 금액 (변경 시 추가 결제 없음) */}
                          <li className="rounded-xl border border-border bg-background/40 p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gold/20 text-gold text-[11px] font-semibold">
                                2
                              </span>
                              <span className="text-xs text-muted-foreground">금액</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">상담 결제 금액</p>
                            <p className="text-lg font-display font-semibold">
                              {typeof booking.price === "number"
                                ? `${booking.price.toLocaleString()}원`
                                : "-"}
                            </p>
                            <p className="mt-1 text-[11px] text-emerald-300">
                              시간 변경 시 기존 결제 내역 유지
                            </p>
                          </li>

                          {/* 3단계: 확정 — 현재 변경 승인 상태 표시 */}
                          <li className="rounded-xl border border-border bg-background/40 p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gold/20 text-gold text-[11px] font-semibold">
                                3
                              </span>
                              <span className="text-xs text-muted-foreground">확정</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground">변경 승인 상태</p>
                            <p className="text-sm font-medium">
                              {approvalState === "none"
                                ? "즉시 반영"
                                : approvalState === "idle"
                                  ? "변경 승인 요청 전"
                                  : approvalState === "pending"
                                    ? "변경 승인 대기 중"
                                    : approvalState === "approved"
                                      ? "직전 요청 승인됨"
                                      : "직전 요청 반려됨"}
                            </p>
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {approvalState === "none"
                                ? "저장 시 새 시간으로 곧바로 적용됩니다."
                                : "관리자 검토 후 처리 상태가 표시됩니다."}
                            </p>
                          </li>
                        </ol>
                      </section>

                      <div
                        className={`flex items-start gap-2 p-3 rounded-lg border text-xs mb-6 ${g.tone}`}
                        data-approval-state={approvalState}
                      >
                        <CheckCircle2 className="h-4 w-4 text-gold shrink-0 mt-0.5" />
                        {g.text}
                      </div>

                      <div className="flex justify-end gap-2">
                        <Button variant="ghost" asChild>
                          <Link to="/mypage">취소</Link>
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => {
                            setAgreeCancel(false);
                            setConfirmCancelOpen(true);
                          }}
                          disabled={submitting}
                          data-action="open-cancel-booking"
                        >
                          예약 취소
                        </Button>
                        <Button
                          variant={buttonVariant}
                          onClick={() => {
                            setAgreeChange(false);
                            setConfirmChangeOpen(true);
                          }}
                          disabled={submitting || (problem !== null && problem !== "same")}
                          data-approval-action={approvalState}
                        >
                          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                          {buttonLabel[approvalState]}
                        </Button>
                      </div>
                    </>
                  );
                })()}
              </>
            )}
          </TabsContent>
        </Tabs>
      </main>
      <SiteFooter />

      {/* 예약 변경 확인 모달 */}
      <AlertDialog open={confirmChangeOpen} onOpenChange={setConfirmChangeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>예약 변경 확인</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  선택한 시간:{" "}
                  <span className="font-medium text-foreground">
                    {selectedDate ? formatDate(selectedDate) : ""} · {selectedTime}
                  </span>
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-xs text-muted-foreground">
                  <li>예약 변경은 상담 시작 24시간 전까지 가능합니다.</li>
                  <li>결제 완료된 예약의 일정 변경은 관리자 승인 후 반영됩니다.</li>
                  <li>변경 후에도 결제 정보는 그대로 유지됩니다.</li>
                </ul>
                <a
                  href={BOOKING_FAQ_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-gold underline underline-offset-2"
                >
                  변경/취소 정책 자세히 보기
                </a>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
            <Checkbox
              checked={agreeChange}
              onCheckedChange={(v) => setAgreeChange(v === true)}
              className="mt-0.5"
            />
            <span>위 변경/취소 정책을 확인했으며 변경 진행에 동의합니다.</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>닫기</AlertDialogCancel>
            <AlertDialogAction
              disabled={!agreeChange || submitting}
              onClick={async (e) => {
                e.preventDefault();
                // React가 disabled를 반영하기 전 연타가 들어와도, 뒤따른
                // 호출이 먼저 반환해 진행 중인 모달을 닫지 않도록 한다.
                if (submittingRef.current) return;
                await submit();
                setConfirmChangeOpen(false);
              }}
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              변경 진행
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 예약 취소 확인 모달 */}
      <AlertDialog open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>예약 취소 확인</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p className="text-destructive">
                  취소하면 예약이 즉시 종료되며 되돌릴 수 없습니다.
                </p>
                <ul className="list-disc pl-4 space-y-0.5 text-xs text-muted-foreground">
                  <li>예약 취소는 상담 시작 24시간 전까지 가능합니다.</li>
                  <li>입금된 예약은 취소 후 결제 내역에서 환불 처리 상태를 확인해 주세요.</li>
                  <li>{REFUND_TIMING_NOTICE}</li>
                </ul>
                <a
                  href={BOOKING_FAQ_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-gold underline underline-offset-2"
                >
                  변경/취소 정책 자세히 보기
                </a>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
            <Checkbox
              checked={agreeCancel}
              onCheckedChange={(v) => setAgreeCancel(v === true)}
              className="mt-0.5"
            />
            <span>위 변경/취소 및 환불 정책을 확인했으며 예약 취소에 동의합니다.</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>닫기</AlertDialogCancel>
            <AlertDialogAction
              disabled={!agreeCancel || submitting}
              onClick={async (e) => {
                e.preventDefault();
                await cancelBooking();
                setConfirmCancelOpen(false);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              예약 취소
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
