import { Calendar as CalendarIcon, Clock, CreditCard, Loader2 } from "lucide-react";
import type { BookingForChange as Booking } from "@/lib/account-bookings";
import { formatBookingDate as formatDate } from "@/lib/format-booking-date";

// 결제일(paid_at)이 없을 때 상태별로 보여줄 안내 문구를 한 곳에서 관리한다.
const paymentGuidanceMessage = (b: Pick<Booking, "status" | "paid_at">): string => {
  if (b.paid_at) return "";
  const map: Record<string, string> = {
    cancelled: "예약이 취소되어 결제가 진행되지 않았습니다",
    pending_payment:
      "입금 후 입금자명을 등록해주세요. 운영자가 입금 내역을 확인하면 예약이 확정됩니다",
    confirmed: "결제 완료 시각 정보가 아직 동기화되지 않았습니다",
    completed: "결제 완료 시각 정보가 아직 동기화되지 않았습니다",
  };
  return map[b.status] ?? "결제 진행 전입니다";
};

export function RescheduleBookingSummary({
  booking,
  refreshing,
  paymentLabel,
}: {
  booking: Booking;
  refreshing: boolean;
  paymentLabel: string;
}) {
  return (
    <>
      {/* 현재 예약 정보 */}
      <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs text-muted-foreground">현재 예약</p>
          <div
            aria-live="polite"
            className={`flex items-center gap-1.5 text-[11px] text-gold/80 transition-opacity duration-300 ${
              refreshing ? "opacity-100" : "opacity-0"
            }`}
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            <span>최신 정보 확인 중…</span>
          </div>
        </div>
        <p className="font-display text-lg font-semibold mb-2">
          {booking.tarotists?.name}{" "}
          <span className="text-sm text-muted-foreground font-normal">
            ({booking.tarotists?.title})
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <CalendarIcon className="h-4 w-4 text-gold" />
            {formatDate(booking.booking_date)}
          </span>
          <span className="flex items-center gap-1.5">
            <Clock className="h-4 w-4 text-gold" />
            {booking.booking_time.slice(0, 5)}
          </span>
          <span className="text-xs px-2 py-0.5 rounded-md border border-gold/30 bg-gold/10 text-gold">
            {booking.status === "confirmed"
              ? "예약 확정"
              : booking.status === "pending_payment"
                ? booking.paid_at
                  ? "입금 확인 중"
                  : "입금 대기"
                : booking.status === "completed"
                  ? "완료"
                  : "취소"}
          </span>
        </div>
      </section>

      {/* 결제 정보 */}
      <section
        aria-live="polite"
        className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6 transition-opacity duration-300"
      >
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <CreditCard className="h-3.5 w-3.5 text-gold" />
            결제 정보
          </p>
          <span
            className={`text-[11px] px-2 py-0.5 rounded-md border ${
              booking.status === "confirmed" || booking.status === "completed"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : booking.status === "pending_payment"
                  ? booking.paid_at
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border-gold/30 bg-gold/10 text-gold"
                  : "border-destructive/40 bg-destructive/10 text-destructive"
            }`}
          >
            {paymentLabel}
          </span>
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <div className="flex justify-between sm:block">
            <dt className="text-xs text-muted-foreground">결제수단</dt>
            <dd className="sm:mt-0.5">
              {booking.payment_method === "bank_transfer"
                ? "계좌이체"
                : booking.payment_method === "toss"
                  ? "토스"
                  : booking.payment_method || "-"}
            </dd>
          </div>
          <div className="flex justify-between sm:block">
            <dt className="text-xs text-muted-foreground">입금자명</dt>
            <dd className="sm:mt-0.5">{booking.depositor_name || "-"}</dd>
          </div>
          <div className="flex justify-between sm:block sm:col-span-2">
            <dt className="text-xs text-muted-foreground">결제일시</dt>
            <dd className="sm:mt-0.5">
              {booking.paid_at
                ? new Date(booking.paid_at).toLocaleString("ko-KR", {
                    year: "numeric",
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "-"}
            </dd>
          </div>
        </dl>
        {/* 결제 안내 문구는 항상 동일한 자리/형식으로 보이도록 고정한다. */}
        <div
          aria-live="polite"
          className="mt-3 min-h-[2.25rem] rounded-md border border-gold/15 bg-background/40 px-3 py-2 text-xs text-muted-foreground flex items-start gap-1.5"
        >
          <span className="mt-0.5 inline-block h-1.5 w-1.5 rounded-full bg-gold/70 shrink-0" />
          <span className="leading-relaxed">
            {paymentGuidanceMessage(booking) || "결제가 정상적으로 완료되었습니다"}
          </span>
        </div>
      </section>
    </>
  );
}

export function RescheduleHistory({ booking }: { booking: Booking }) {
  return (
    <>
      {booking.reschedule_status === "pending" &&
      booking.pending_reschedule_date &&
      booking.pending_reschedule_time ? (
        <section className="rounded-2xl border border-blue-500/30 bg-blue-500/10 p-5">
          <p className="text-xs text-blue-300 mb-1 tracking-wider">변경 대기 중</p>
          <p className="text-sm">
            요청 시간:{" "}
            <span className="font-medium">
              {formatDate(booking.pending_reschedule_date)} ·{" "}
              {booking.pending_reschedule_time.slice(0, 5)}
            </span>
          </p>
          <p className="text-xs text-muted-foreground mt-2">
            관리자 확인 후 새 시간으로 반영됩니다.
          </p>
        </section>
      ) : booking.reschedule_status === "approved" ? (
        <section className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
          <p className="text-xs text-emerald-300 mb-1 tracking-wider">변경 반영됨</p>
          <p className="text-sm">현재 예약 시간이 요청하신 시간으로 반영되었습니다.</p>
        </section>
      ) : booking.reschedule_status === "rejected" ? (
        <section className="rounded-2xl border border-destructive/30 bg-destructive/10 p-5">
          <p className="text-xs text-destructive mb-1 tracking-wider">변경 반려됨</p>
          <p className="text-sm text-muted-foreground">
            최근 변경 요청이 반려되었습니다. 다른 시간으로 다시 요청해주세요.
          </p>
        </section>
      ) : (
        <div className="rounded-2xl border border-border bg-card/40 p-6 text-sm text-muted-foreground text-center">
          아직 변경 요청 내역이 없습니다.
        </div>
      )}
    </>
  );
}
