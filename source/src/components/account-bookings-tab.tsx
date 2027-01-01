import { withinCancellationWindow } from "@/lib/booking-cancellation";
import { canReportDeposit, depositReview, paidBooking, refundLabel } from "@/lib/deposit-review";
import { DepositReviewNotice } from "@/components/deposit-review-notice";
import { ConsultRoomLink } from "@/components/consult-room-link";
import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { Calendar, Clock, Loader2, Edit, X as XIcon, AlertCircle } from "lucide-react";
import { TabsContent } from "@/components/ui/tabs";
import { MyBookingCalendar } from "@/components/my-booking-calendar";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BookingReviewEntry } from "@/components/tarotist-reviews";
import { formatBookingDate as formatDate } from "@/lib/format-booking-date";
import type { AccountBooking as Booking } from "@/lib/account-bookings";

const statusLabel = {
  pending_payment: "입금 대기",
  confirmed: "예약 확정",
  completed: "완료",
  cancelled: "취소",
} as const;

function bookingStart(b: Pick<Booking, "booking_date" | "booking_time">) {
  return Date.parse(`${b.booking_date}T${b.booking_time.slice(0, 5)}:00+09:00`);
}

type StatusFilter = "all" | Booking["status"];

// 입금 확인 중인 예약은 상담 시간이 지나도 확인할 수 있게 예정 목록에 남긴다.
function groupBookings(bookings: Booking[], statusFilter: StatusFilter, now: number) {
  const currentBooking = (b: Booking) => {
    if (depositReview(b)) return true;
    if (b.status !== "confirmed" && b.status !== "pending_payment") return false;
    return bookingStart(b) + (b.duration_min ?? 30) * 60_000 > now;
  };
  const filteredBookings =
    statusFilter === "all"
      ? bookings
      : bookings.filter((b) => (depositReview(b) ? "pending_payment" : b.status) === statusFilter);
  const upcoming = filteredBookings
    .filter(currentBooking)
    .sort(
      (a, b) =>
        Number(!!b.is_instant) - Number(!!a.is_instant) || bookingStart(a) - bookingStart(b),
    );
  const past = filteredBookings.filter((b) => !currentBooking(b));

  return { upcoming, past };
}

function ReservationControls({
  booking: b,
  now,
  openCancel,
  cancelling,
}: {
  booking: Booking;
  now: number;
  openCancel: () => void;
  cancelling: boolean;
}) {
  const live = !b.payment_environment || b.payment_environment === "live";
  const pending = canReportDeposit(b);
  const reviewing = !!depositReview(b);
  const untilStart = bookingStart(b) - now;
  const cancelAllowed = withinCancellationWindow(
    { booking_date: b.booking_date, booking_time: b.booking_time.slice(0, 5) },
    now,
  );
  return (
    <div className="flex w-full flex-wrap items-center gap-2 border-t border-gold/10 pt-3">
      {live && reviewing && <DepositReviewNotice flagged={!!b.deposit_flagged_at} />}
      {live && pending && (
        <Button variant="gold" size="sm" asChild>
          <Link
            to="/payments/checkout"
            search={{ bookingId: b.id }}
            data-testid="mypage-deposit-report-link"
          >
            입금 안내 · 보고
          </Link>
        </Button>
      )}
      {live && paidBooking(b) && <ConsultRoomLink bookingId={b.id} />}
      {live && b.tarotist_id && (
        <Button variant="outline" size="sm" asChild>
          <Link to="/messages" search={{ counselorId: b.tarotist_id, bookingId: b.id }}>
            이 예약 문의
          </Link>
        </Button>
      )}
      {b.is_instant && pending && live && (
        <Button asChild size="sm" variant="ghost">
          <Link to="/instant">미입금 취소</Link>
        </Button>
      )}
      {(!b.is_instant || b.status === "confirmed") && (
        <details className="w-full text-sm">
          <summary className="w-fit cursor-pointer py-2 font-medium text-muted-foreground hover:text-foreground">
            {b.is_instant ? "상담 상세" : "예약 관리"}
          </summary>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link to="/booking/$bookingId" params={{ bookingId: b.id }}>
                예약 상세
              </Link>
            </Button>
            {!reviewing && b.status === "confirmed" && live && (
              <Button size="sm" variant="outline" asChild>
                <Link to="/consultation/$bookingId" params={{ bookingId: b.id }}>
                  상담 기록
                </Link>
              </Button>
            )}
            {!reviewing && !b.is_instant && untilStart > 0 && (
              <Button size="sm" variant="outline" asChild>
                <Link
                  to="/booking-change/$bookingId"
                  params={{ bookingId: b.id }}
                  search={{ tab: "change" }}
                >
                  <Edit className="h-3.5 w-3.5" />
                  시간 변경
                </Link>
              </Button>
            )}
            {!reviewing && !b.is_instant && cancelAllowed && (
              <Button
                size="sm"
                variant="ghost"
                onClick={openCancel}
                disabled={cancelling}
                className="text-destructive hover:text-destructive"
              >
                <XIcon className="h-3.5 w-3.5" />
                취소
              </Button>
            )}
          </div>
          {!reviewing && !b.is_instant && (
            <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
              <AlertCircle className="h-3 w-3 shrink-0" />
              {cancelAllowed
                ? "상담 시작 24시간 전까지 취소할 수 있어요."
                : "상담 시작 24시간 이내에는 취소할 수 없어요."}
            </p>
          )}
        </details>
      )}
    </div>
  );
}

const statusBadgeClass: Record<keyof typeof statusLabel, string> = {
  pending_payment: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  confirmed: "bg-gold/15 text-gold border-gold/30",
  completed: "bg-secondary/40 text-muted-foreground border-border",
  cancelled: "bg-destructive/15 text-destructive border-destructive/30",
};

function getPaymentBadge(b: Booking) {
  const refund = refundLabel(b);
  if (refund)
    return {
      label: b.status === "cancelled" ? "취소 · " + refund : refund,
      className: statusBadgeClass.cancelled,
    };
  const review = depositReview(b);
  if (review) return { label: review, className: statusBadgeClass.pending_payment };
  return {
    label: statusLabel[b.status],
    className: statusBadgeClass[b.status],
  };
}

// Keep the view and filters above TabsContent so switching tabs preserves them.
export function AccountBookingsTab({
  bookings,
  bookingStatus,
  retryBookings,
  onCancel,
  cancelling,
}: {
  bookings: Booking[];
  bookingStatus: "ready" | "loading" | "error";
  retryBookings: () => void;
  onCancel: (booking: Booking) => void;
  cancelling: boolean;
}) {
  const [bookingView, setBookingView] = useState<"list" | "calendar">("list");
  // 예약 상태 필터
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  // 상담 시작과 종료는 기기 날짜 대신 한국 시간의 예약 시각을 기준으로 계산한다.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);

  const { upcoming, past } = groupBookings(bookings, statusFilter, now);

  return (
    <TabsContent value="bookings" className="mt-0 space-y-12">
      {bookingStatus === "ready" && (
        <div role="group" aria-label="예약 보기 방식" className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={bookingView === "list" ? "default" : "outline"}
            aria-pressed={bookingView === "list"}
            onClick={() => setBookingView("list")}
          >
            목록 보기
          </Button>
          <Button
            type="button"
            variant={bookingView === "calendar" ? "default" : "outline"}
            aria-pressed={bookingView === "calendar"}
            onClick={() => setBookingView("calendar")}
          >
            월간 달력 보기
          </Button>
        </div>
      )}
      {bookingStatus === "ready" && bookingView === "calendar" && (
        <MyBookingCalendar bookings={bookings} statusLabels={statusLabel} />
      )}
      <section hidden={bookingStatus === "ready" && bookingView === "calendar"}>
        <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
          <h2 className="font-display text-xl font-semibold">
            {bookingStatus === "ready" ? `예정된 상담 (${upcoming.length})` : "내 예약 내역"}
          </h2>
          {bookingStatus === "ready" && (
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
              <SelectTrigger className="w-40 h-9 bg-card/40 border-gold/20 text-sm">
                <SelectValue placeholder="전체 상태" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">전체</SelectItem>
                <SelectItem value="pending_payment">입금 대기·확인 중</SelectItem>
                <SelectItem value="confirmed">예약 확정</SelectItem>
                <SelectItem value="completed">완료</SelectItem>
                <SelectItem value="cancelled">취소</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>

        {bookingStatus === "loading" ? (
          <div role="status" className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-gold" aria-hidden="true" />
            <span className="sr-only">예약 내역을 불러오는 중이에요.</span>
          </div>
        ) : bookingStatus === "error" ? (
          <div className="space-y-3 rounded-2xl border p-5">
            <p role="alert">예약 내역을 불러오지 못했어요.</p>
            <Button type="button" variant="outline" onClick={retryBookings}>
              예약 내역 다시 불러오기
            </Button>
          </div>
        ) : upcoming.length === 0 && statusFilter !== "all" ? (
          past.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">선택한 상태의 예약이 없어요.</p>
          ) : null
        ) : upcoming.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gold/30 p-5 sm:p-10 text-center">
            <p className="text-muted-foreground mb-4">예정된 상담이 없습니다.</p>
            <Button variant="gold" asChild>
              <Link to="/consult">예약 상담 신청</Link>
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {upcoming.map((b) => (
              <div
                key={b.id}
                className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5"
              >
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      {b.is_instant && <span className="text-xs text-gold">실시간 상담</span>}
                      {(() => {
                        const badge = getPaymentBadge(b);
                        return (
                          <span
                            className={`text-xs px-2 py-0.5 rounded-md border ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        );
                      })()}
                      {b.reschedule_status === "pending" && (
                        <span className="text-xs px-2 py-0.5 rounded-md border bg-blue-500/15 text-blue-300 border-blue-500/40">
                          변경 대기
                        </span>
                      )}
                      {b.reschedule_status === "approved" && (
                        <span className="text-xs px-2 py-0.5 rounded-md border bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                          변경 반영됨
                        </span>
                      )}
                      {b.reschedule_status === "rejected" && (
                        <span className="text-xs px-2 py-0.5 rounded-md border bg-destructive/15 text-destructive border-destructive/30">
                          변경 반려
                        </span>
                      )}
                    </div>
                    {b.payment_environment && b.payment_environment !== "live" && (
                      <p className="text-sm text-gold mb-2">
                        테스트 예약 · 실제 결제 아님 ·{" "}
                        {b.payment_environment === "simulation" ? "로컬 모의" : "결제사 TEST"}
                      </p>
                    )}
                    {b.is_instant && canReportDeposit(b) && (
                      <p className="mb-1 text-sm text-gold">
                        수락 후 5분 안에 입금 보고를 마쳐 주세요.
                      </p>
                    )}
                    {!canReportDeposit(b) || b.is_instant ? (
                      <p
                        className="font-display text-lg font-semibold mb-2"
                        data-testid={`tarotist-text-${b.id}`}
                      >
                        {b.tarotists?.name} ({b.tarotists?.title})
                      </p>
                    ) : (
                      <Link
                        to="/booking-change/$bookingId"
                        params={{ bookingId: b.id }}
                        search={{ tab: "change" as const }}
                        className="block hover:text-gold transition-colors"
                        data-testid={`tarotist-link-${b.id}`}
                      >
                        <p className="font-display text-lg font-semibold mb-2">
                          {b.tarotists?.name} ({b.tarotists?.title})
                        </p>
                      </Link>
                    )}
                    <div className="flex items-center gap-4 text-sm text-muted-foreground flex-wrap">
                      <span className="flex items-center gap-1.5">
                        <Calendar className="h-4 w-4 text-gold" />
                        {formatDate(b.booking_date)}
                      </span>
                      {!b.is_instant && (
                        <span className="flex items-center gap-1.5">
                          <Clock className="h-4 w-4 text-gold" />
                          {b.booking_time.slice(0, 5)}
                        </span>
                      )}
                      <span>
                        {b.party_size}명 · {b.duration_min}분
                      </span>
                      <span>예약 금액 {b.price.toLocaleString()}원</span>
                    </div>
                    {b.reschedule_status === "pending" &&
                      b.pending_reschedule_date &&
                      b.pending_reschedule_time && (
                        <p className="text-xs text-blue-300 mt-2">
                          요청한 시간: {formatDate(b.pending_reschedule_date)} ·{" "}
                          {b.pending_reschedule_time.slice(0, 5)} (관리자 확인 중)
                        </p>
                      )}
                  </div>
                  <ReservationControls
                    booking={b}
                    now={now}
                    openCancel={() => onCancel(b)}
                    cancelling={cancelling}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 지난 기록 */}
      {bookingStatus === "ready" && past.length > 0 && (
        <section hidden={bookingView === "calendar"}>
          <h2 className="font-display text-xl font-semibold mb-4">지난 상담</h2>
          <div className="space-y-3">
            {past.map((b) => (
              <div
                key={b.id}
                className="rounded-2xl border border-border bg-card/20 p-5 opacity-80"
              >
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <p className="font-medium">{b.tarotists?.name}</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {formatDate(b.booking_date)} ·{" "}
                      {b.is_instant ? "실시간 상담" : b.booking_time.slice(0, 5)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {b.party_size}명 · {b.duration_min}분 · 예약 금액 {b.price.toLocaleString()}원
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {b.tarotist_id &&
                      (!b.payment_environment || b.payment_environment === "live") && (
                        <Button variant="outline" size="sm" asChild>
                          <Link
                            to="/messages"
                            search={{ counselorId: b.tarotist_id, bookingId: b.id }}
                          >
                            지난 예약 문의
                          </Link>
                        </Button>
                      )}
                    <span
                      className={`text-xs px-2 py-0.5 rounded-md border ${getPaymentBadge(b).className}`}
                    >
                      {getPaymentBadge(b).label}
                    </span>
                    {(b.status === "confirmed" ||
                      b.status === "completed" ||
                      (b.status === "cancelled" &&
                        b.is_instant &&
                        b.paid_at &&
                        b.payment_environment === "live")) &&
                      (!b.payment_environment || b.payment_environment === "live") && (
                        <Button variant="outline" size="sm" asChild>
                          <Link to="/consult-room/$bookingId" params={{ bookingId: b.id }}>
                            {b.is_instant && b.status !== "completed"
                              ? "입장·환불 확인"
                              : "대화 내역"}
                          </Link>
                        </Button>
                      )}
                    {(b.status === "confirmed" || b.status === "completed") &&
                      (!b.payment_environment || b.payment_environment === "live") && (
                        <Button variant="gold" size="sm" asChild>
                          <Link to="/consultation/$bookingId" params={{ bookingId: b.id }}>
                            상담 기록
                          </Link>
                        </Button>
                      )}
                    {b.status === "completed" && b.tarotist_id && (
                      <Button variant="outline" size="sm" asChild>
                        <Link to="/consult" search={{ tarotistId: b.tarotist_id }}>
                          같은 선생님에게 다시 예약
                        </Link>
                      </Button>
                    )}
                  </div>
                </div>
                {b.status === "cancelled" &&
                  !b.paid_at &&
                  b.deposit_reported_at &&
                  !refundLabel(b) && (
                    <DepositReviewNotice cancelled flagged={!!b.deposit_flagged_at} />
                  )}
                {refundLabel(b) && (
                  <p className="mt-2 text-sm">
                    환불 금액 {(b.refund_amount ?? 0).toLocaleString("ko-KR")}원 ·{" "}
                    <Link className="underline" to="/payments/history">
                      처리 내역 보기
                    </Link>
                  </p>
                )}
                {b.status === "completed" && <BookingReviewEntry bookingId={b.id} />}
              </div>
            ))}
          </div>
        </section>
      )}
    </TabsContent>
  );
}
