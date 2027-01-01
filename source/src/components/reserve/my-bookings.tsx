import { withinCancellationWindow } from "@/lib/booking-cancellation";
import { canReportDeposit, depositReview, paidBooking, refundLabel } from "@/lib/deposit-review";
import { DepositReviewNotice } from "@/components/deposit-review-notice";
import { useRef } from "react";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConsultRoomLink } from "@/components/consult-room-link";
import { CancelBookingModal } from "@/components/cancel-booking-modal";
import { useCancelBooking } from "@/hooks/use-cancel-booking";
import { myBookingFields, type MyBooking, type useMyBookings } from "@/hooks/use-my-bookings";
import {
  PAYMENT_STATUS_LABEL,
  PAYMENT_STATUS_VARIANT,
  toPaymentStatus,
} from "@/lib/payment-status";

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "예약확정",
  completed: "상담완료",
  cancelled: "취소됨",
};

function normTime(t: string) {
  const hhmm = t.slice(0, 5);
  return hhmm.indexOf(":") === 1 ? `0${hhmm}` : hhmm;
}

type MyBookingsPanelProps = {
  userId: string | undefined;
  bookings: ReturnType<typeof useMyBookings>;
  onCancelled: () => void;
};

export function MyBookingsPanel({ userId, bookings, onCancelled }: MyBookingsPanelProps) {
  const { mine, loadMine, updateBooking } = bookings;
  const myBookings = mine.status === "ready" ? mine.rows : [];
  const cancelOrigin = useRef<HTMLButtonElement | null>(null);
  const cancelRow = useRef<HTMLLIElement | null>(null);
  const unpaid = myBookings.filter((b) => canReportDeposit(b));
  const reviews = myBookings.filter(depositReview).length;
  const unpaidTotal = unpaid.reduce((sum, b) => sum + b.price, 0);
  const paidTotal = myBookings
    .filter((b) => !depositReview(b) && toPaymentStatus(b.payment_status) === "paid")
    .reduce((sum, b) => sum + b.price, 0);
  const refundedTotal = myBookings
    .filter((b) => toPaymentStatus(b.payment_status) === "refunded")
    .reduce((sum, b) => sum + (b.refund_amount ?? 0), 0);

  const cancel = useCancelBooking({
    expectedActorId: userId,
    analyticsSource: "reserve",
    refetchSelect: myBookingFields,
    onOptimisticUpdate: (id) => {
      // The RPC acknowledged cancellation. Monetary fields come from the row read.
      updateBooking(id, (row) => ({ ...row, status: "cancelled" }));
      onCancelled();
    },
    onAfterRefetch: (id, fresh) => {
      const row = fresh as MyBooking | null;
      if (row?.id === id) updateBooking(id, () => row);
    },
  });
  const restoreCancelFocus = () => {
    const origin = cancelOrigin.current;
    if (origin?.isConnected && !origin.disabled) origin.focus();
    else cancelRow.current?.querySelector<HTMLAnchorElement>("a")?.focus();
  };

  return (
    <>
      <section className="mt-10">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">내 예약 관리</h2>
          {userId && mine.status === "ready" && (
            <div className="flex flex-wrap gap-2">
              <Badge
                variant={unpaidTotal > 0 ? "destructive" : "secondary"}
                data-testid="reserve-unpaid-total"
              >
                미결제 {unpaid.length}건 · {unpaidTotal.toLocaleString()}원
              </Badge>
              {reviews > 0 && <Badge variant="secondary">입금 확인 중 {reviews}건</Badge>}
              <Badge variant="default" data-testid="reserve-paid-total">
                결제 완료 {paidTotal.toLocaleString()}원
              </Badge>
              <Badge variant="outline" data-testid="reserve-refunded-total">
                환불 {refundedTotal.toLocaleString()}원
              </Badge>
            </div>
          )}
        </div>

        {!userId && (
          <p className="text-sm text-muted-foreground">로그인하면 예약 내역을 관리할 수 있어요.</p>
        )}

        {userId && (
          <>
            <ul className="space-y-2" data-testid="reserve-my-bookings">
              {mine.status === "loading" && (
                <li className="text-sm text-muted-foreground">
                  <span role="status">예약 내역을 불러오는 중…</span>
                </li>
              )}
              {mine.status === "error" && (
                <li className="space-y-2">
                  <p role="alert">예약 내역을 불러오지 못했어요.</p>
                  <Button variant="outline" size="sm" onClick={() => void loadMine()}>
                    예약 내역 다시 불러오기
                  </Button>
                </li>
              )}
              {mine.status === "ready" && myBookings.length === 0 && (
                <li className="text-sm text-muted-foreground">아직 예약이 없어요.</li>
              )}
              {myBookings.map((b) => (
                <li
                  key={b.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm"
                  data-testid="reserve-my-booking"
                >
                  <Link
                    to="/booking/$bookingId"
                    params={{ bookingId: b.id }}
                    className="font-medium underline-offset-4 hover:underline"
                    data-testid="reserve-booking-detail-link"
                  >
                    {b.booking_date} {b.is_instant ? "실시간 상담" : normTime(b.booking_time)}
                  </Link>
                  <span className="text-muted-foreground">
                    {b.duration_min}분 · {b.party_size}명
                  </span>
                  <span className="tabular-nums">{b.price.toLocaleString()}원</span>
                  <Badge variant={b.status === "cancelled" ? "outline" : "secondary"}>
                    {depositReview(b) ?? STATUS_LABEL[b.status] ?? b.status}
                  </Badge>
                  {(() => {
                    if (depositReview(b)) return null;
                    const ps = toPaymentStatus(b.payment_status);
                    if (
                      ps === "unpaid" &&
                      (b.status === "pending_payment" || b.status === "cancelled")
                    )
                      return null;
                    return (
                      <Badge
                        variant={PAYMENT_STATUS_VARIANT[ps]}
                        data-testid="reserve-payment-status"
                      >
                        {refundLabel(b) ?? PAYMENT_STATUS_LABEL[ps]}
                        {ps === "refunded" && b.refund_amount
                          ? ` ${b.refund_amount.toLocaleString()}원`
                          : ""}
                      </Badge>
                    );
                  })()}
                  {(depositReview(b) ||
                    (b.status === "cancelled" &&
                      !b.paid_at &&
                      b.deposit_reported_at &&
                      !refundLabel(b))) && (
                    <DepositReviewNotice
                      cancelled={b.status === "cancelled"}
                      flagged={!!b.deposit_flagged_at}
                    />
                  )}
                  <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
                    {b.status === "confirmed" && paidBooking(b) && (
                      <ConsultRoomLink bookingId={b.id} />
                    )}
                    {b.is_instant && b.status === "cancelled" && b.paid_at && (
                      <Button size="sm" variant="outlineGold" asChild>
                        <Link to="/consult-room/$bookingId" params={{ bookingId: b.id }}>
                          입장·환불 확인
                        </Link>
                      </Button>
                    )}
                    {b.status === "completed" && (
                      <Button size="sm" variant="outlineGold" asChild>
                        <Link to="/consultation/$bookingId" params={{ bookingId: b.id }}>
                          상담 기록
                        </Link>
                      </Button>
                    )}
                    {canReportDeposit(b) && (
                      <Button variant="gold" size="sm" asChild data-testid="reserve-pay-now">
                        <Link to="/payments/checkout" search={{ bookingId: b.id }}>
                          입금 안내 · 보고
                        </Link>
                      </Button>
                    )}
                    {b.tarotist_id && (
                      <Button size="sm" variant="outline" asChild>
                        <Link
                          to="/messages"
                          search={{ counselorId: b.tarotist_id, bookingId: b.id }}
                        >
                          이 예약 문의
                        </Link>
                      </Button>
                    )}
                    {b.is_instant && canReportDeposit(b) && (
                      <Button size="sm" variant="ghost" asChild>
                        <Link to="/instant">미입금 취소</Link>
                      </Button>
                    )}
                    {!b.is_instant &&
                      !depositReview(b) &&
                      !refundLabel(b) &&
                      b.status !== "cancelled" &&
                      b.status !== "completed" &&
                      withinCancellationWindow({
                        booking_date: b.booking_date,
                        booking_time: normTime(b.booking_time),
                      }) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={cancel.cancelling}
                          onClick={(event) => {
                            cancelOrigin.current = event.currentTarget;
                            cancelRow.current = event.currentTarget.closest("li");
                            cancel.openCancelModal(b);
                          }}
                        >
                          취소
                        </Button>
                      )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <CancelBookingModal
        cancel={cancel}
        open={!!cancel.cancelTarget}
        returnFocus={restoreCancelFocus}
      />
    </>
  );
}
