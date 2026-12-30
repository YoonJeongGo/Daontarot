import { canReportDeposit, depositReview, refundLabel } from "@/lib/deposit-review";
import { useRef } from "react";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { counselorBookingLabels } from "@/lib/counselor-bookings";
import type { InquiryRoom } from "@/lib/inquiry-chat";
import { useCommunityLoad } from "@/lib/use-community-load";
import { getHoursUntilStart, useCancelBooking } from "@/hooks/use-cancel-booking";
import { CatalogFailure } from "./catalog-ui";
import { CancelBookingModal } from "./cancel-booking-modal";
import { Button } from "./ui/button";

const bookingFields =
  "id,user_id,tarotist_id,booking_date,booking_time,price,paid_at,status,payment_route,confirmation_basis,deposit_reported_at,deposit_flagged_at,payment_status,refund_amount,is_instant,payment_environment" as const;

export function InquiryLinkedBookings({ actorId, room }: { actorId: string; room: InquiryRoom }) {
  const list = useCommunityLoad(
    `inquiry-bookings:${actorId}:${room.id}:${room.bookingIds.join(",")}`,
    room.amCustomer,
    async () => {
      // Keep the URL of each PostgREST lookup bounded for long-running conversations.
      const batches = [];
      for (let offset = 0; offset < room.bookingIds.length; offset += 50) {
        const { data, error } = await supabase
          .from("bookings")
          .select(bookingFields)
          .eq("user_id", actorId)
          .eq("tarotist_id", room.counselorId)
          .in("id", room.bookingIds.slice(offset, offset + 50));
        if (error || !data) throw new Error("연결된 예약을 불러오지 못했어요.");
        batches.push(...data);
      }
      return new Map(
        batches
          .filter((row) => row.user_id === actorId && row.tarotist_id === room.counselorId)
          .map((row) => [row.id, row]),
      );
    },
  );
  const returnTo = useRef<{
    id: string;
    button: HTMLButtonElement;
    row: HTMLLIElement | null;
    cancelled: boolean;
  } | null>(null);
  const bookingList = useRef<HTMLUListElement | null>(null);
  const cancel = useCancelBooking({
    expectedActorId: actorId,
    analyticsSource: "inquiry",
    refetchSelect: bookingFields,
    onOptimisticUpdate: (bookingId) => {
      if (returnTo.current?.id === bookingId) returnTo.current.cancelled = true;
      list.reload();
    },
  });
  return (
    <section aria-label="연결된 예약" className="space-y-2">
      {list.loading && <p role="status">예약 확인 중</p>}
      {list.error && <CatalogFailure message={list.error} retry={list.reload} />}
      <ul className="space-y-2" ref={bookingList}>
        {room.bookingIds.map((id) => {
          const booking = list.data?.get(id);
          const cancellable =
            booking &&
            !booking.is_instant &&
            !depositReview(booking) &&
            !refundLabel(booking) &&
            (booking.status === "pending_payment" || booking.status === "confirmed");
          const withinCancellationWindow = cancellable && getHoursUntilStart(booking) >= 24;
          return (
            <li key={id} className="space-y-1" data-testid={`inquiry-linked-booking-${id}`}>
              {booking && (
                <p className="text-sm">
                  {booking.booking_date}{" "}
                  {booking.is_instant ? "실시간 상담" : booking.booking_time.slice(0, 5)} ·{" "}
                  {refundLabel(booking) ??
                    depositReview(booking) ??
                    counselorBookingLabels[booking.status]}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  to="/booking/$bookingId"
                  params={{ bookingId: id }}
                  search={{ inquiryRoom: room.id }}
                  className="text-sm underline"
                >
                  연결된 예약 보기
                </Link>
                {booking?.payment_environment === "live" &&
                  canReportDeposit(booking) &&
                  booking.is_instant && (
                    <Link
                      className="inline-flex min-h-11 items-center text-sm text-gold"
                      to="/instant"
                    >
                      입금 안내 · 미입금 취소
                    </Link>
                  )}
                {booking?.payment_environment === "live" &&
                  (booking.status === "confirmed" || booking.status === "completed") && (
                    <Link
                      className="inline-flex min-h-11 items-center text-sm text-gold"
                      to="/consult-room/$bookingId"
                      params={{ bookingId: id }}
                    >
                      {booking.status === "completed" ? "대화 내역 보기" : "상담 채팅방"}
                    </Link>
                  )}
                {cancellable && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cancel.cancelling || !withinCancellationWindow}
                    onClick={(event) => {
                      const button = event.currentTarget;
                      returnTo.current = {
                        id,
                        button,
                        row: button.closest("li"),
                        cancelled: false,
                      };
                      cancel.openCancelModal(booking);
                    }}
                  >
                    예약 취소
                  </Button>
                )}
              </div>
              {cancellable && !withinCancellationWindow && (
                <p className="text-xs text-muted-foreground">
                  예약 취소는 상담 시작 24시간 전까지 가능해요.{" "}
                  <Link to="/support" className="underline">
                    취소 문의
                  </Link>
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <CancelBookingModal
        cancel={cancel}
        open={!!cancel.cancelTarget}
        returnFocus={() => {
          const selected = returnTo.current;
          if (
            selected &&
            !selected.cancelled &&
            selected.button.isConnected &&
            !selected.button.disabled
          ) {
            selected.button.focus();
          } else {
            const link = selected?.row?.isConnected ? selected.row.querySelector("a") : null;
            (link ?? bookingList.current?.querySelector("a"))?.focus();
          }
        }}
      />
    </section>
  );
}
