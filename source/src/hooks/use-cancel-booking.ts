import { useState, useCallback, useEffect, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import { cancelBookingFn, type CancelBookingResult } from "@/lib/cancel-booking.functions";
import { readCancelledBooking } from "@/lib/customer-bookings";
import { toast } from "@/lib/toast-dedupe";
import { emitBookingCancelEvent, type BookingCancelEvent } from "@/lib/booking-analytics";

import {
  cancellationPreview,
  needsDepositSupport,
  type BookingForCancel,
} from "@/lib/booking-cancellation";
export {
  getHoursUntilStart,
  type BookingForCancel,
  type CancelPreviewInfo,
} from "@/lib/booking-cancellation";

export type CancelBookingOptions = {
  expectedActorId?: string;
  onOptimisticUpdate: (bookingId: string, result: CancelBookingResult) => void;
  onAfterRefetch?: (bookingId: string, fresh: unknown) => void;
  onNavigateAfterUnpaidCancel?: () => void;
  /** Identifier for where the cancel was triggered, e.g. "mypage" / "checkout". */
  analyticsSource?: string;
  /** Optional extra listener; complements global emitBookingCancelEvent. */
  onCancelEvent?: (event: BookingCancelEvent) => void;
};

export type CancelResult =
  | { type: "success"; result: CancelBookingResult }
  | { type: "error"; message: string };

export function useCancelBooking({
  expectedActorId,
  refetchSelect,
  onOptimisticUpdate,
  onAfterRefetch,
  onNavigateAfterUnpaidCancel,
  analyticsSource = "unknown",
  onCancelEvent,
}: CancelBookingOptions & { refetchSelect?: string }) {
  const [cancelling, setCancelling] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [cancelAgree, setCancelAgree] = useState(false);
  const [previewBooking, setPreviewBooking] = useState<BookingForCancel | null>(null);
  const [cancelResult, setCancelResult] = useState<CancelResult | null>(null);

  const cancelBookingCall = useServerFn(cancelBookingFn);
  const lifetime = useRef({ active: false });
  useEffect(() => {
    const current = { active: true };
    lifetime.current = current;
    return () => {
      current.active = false;
    };
  }, []);

  const cancelPreview = previewBooking ? cancellationPreview(previewBooking) : null;

  const openCancelModal = useCallback((booking: BookingForCancel) => {
    if (needsDepositSupport(booking)) {
      toast.error("입금 확인 중에는 고객센터에 취소를 문의해 주세요.");
      return;
    }
    setCancelTarget(booking.id);
    setCancelAgree(false);
    setPreviewBooking(booking);
    setCancelResult(null);
  }, []);

  const closeCancelModal = useCallback(() => {
    setCancelTarget(null);
    setCancelAgree(false);
    setPreviewBooking(null);
    setCancelResult(null);
  }, []);

  const clearCancelResult = useCallback(() => {
    setCancelResult(null);
  }, []);

  const refetchCancelledBooking = useCallback(
    async (bookingId: string, attempt = 0, owner = lifetime.current): Promise<void> => {
      if (!owner.active || owner !== lifetime.current) return;
      try {
        const { data: fresh, error } = await readCancelledBooking(bookingId, refetchSelect);
        if (!owner.active || owner !== lifetime.current) return;
        if (error) throw error;
        onAfterRefetch?.(bookingId, fresh ?? null);
      } catch (_e) {
        if (!owner.active || owner !== lifetime.current) return;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
          return refetchCancelledBooking(bookingId, attempt + 1, owner);
        }
        toast.error("최신 예약 정보를 불러오지 못했어요", {
          description: "취소는 완료되었어요. 잠시 후 다시 시도해주세요.",
          duration: 10000,
          action: {
            label: "다시 불러오기",
            onClick: () => {
              void refetchCancelledBooking(bookingId, 0, owner);
            },
          },
        });
      }
    },
    [onAfterRefetch, refetchSelect],
  );

  const executeCancel = useCallback(
    async (bookingId: string, wasPaid: boolean) => {
      const owner = lifetime.current;
      if (cancelling || !owner.active) return null;
      setCancelling(true);
      const startedAt = Date.now();
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${bookingId}-${startedAt}-${Math.random().toString(36).slice(2)}`;
      let result: CancelBookingResult;
      try {
        result = await cancelBookingCall({
          data: expectedActorId ? { bookingId, expectedActorId } : { bookingId },
        });
      } catch (e) {
        if (!owner.active || owner !== lifetime.current) return null;
        setCancelling(false);
        const message = e instanceof Error ? e.message : "예약 취소에 실패했어요";
        setCancelResult({ type: "error", message });
        toast.error(message);
        const failureEvent: BookingCancelEvent = {
          type: "booking_cancel_failure",
          bookingId,
          wasPaid,
          message,
          durationMs: Date.now() - startedAt,
          source: analyticsSource,
          at: new Date().toISOString(),
          idempotencyKey,
        };
        emitBookingCancelEvent(failureEvent);
        onCancelEvent?.(failureEvent);
        return null;
      }

      if (!owner.active || owner !== lifetime.current) return null;
      onOptimisticUpdate(bookingId, result);
      await refetchCancelledBooking(bookingId, 0, owner);
      if (!owner.active || owner !== lifetime.current) return null;
      setCancelling(false);

      setCancelResult({ type: "success", result });

      const successEvent: BookingCancelEvent = {
        type: "booking_cancel_success",
        bookingId,
        wasPaid,
        refundPolicy: result.refundPolicy,
        refundAmount: result.refundAmount ?? 0,
        durationMs: Date.now() - startedAt,
        source: analyticsSource,
        at: new Date().toISOString(),
        idempotencyKey,
      };
      emitBookingCancelEvent(successEvent);
      onCancelEvent?.(successEvent);

      if (result.refundPolicy === "full") {
        toast.success(
          `예약이 취소되었습니다. ${result.refundAmount.toLocaleString("ko-KR")}원의 환불 정보가 기록됐습니다. 실제 송금 여부와 일정은 운영자에게 확인해주세요.`,
        );
      } else if (result.refundPolicy === "none") {
        toast.success(
          "예약이 취소되었습니다. 상담 시작 24시간 이내 취소로 환불은 제공되지 않습니다.",
        );
      } else {
        toast.success("예약이 취소되었습니다.");
      }

      if (!wasPaid && onNavigateAfterUnpaidCancel) {
        onNavigateAfterUnpaidCancel();
      }

      return result;
    },
    [
      cancelling,
      cancelBookingCall,
      expectedActorId,
      onOptimisticUpdate,
      refetchCancelledBooking,
      onNavigateAfterUnpaidCancel,
      analyticsSource,
      onCancelEvent,
    ],
  );

  const doCancel = useCallback(async () => {
    if (!cancelTarget || cancelling) return;
    const wasPaid = !!previewBooking?.paid_at;
    await executeCancel(cancelTarget, wasPaid);
    // 모달은 cancelResult 상태에 따라 내부에서 결과 화면으로 전환;
    // 닫기는 사용자가 결과 화면의 "확인"을 누를 때 수행
  }, [cancelTarget, cancelling, previewBooking, executeCancel]);

  return {
    cancelling,
    previewBooking,
    cancelTarget,
    cancelAgree,
    setCancelAgree,
    cancelPreview,
    cancelResult,
    clearCancelResult,
    openCancelModal,
    closeCancelModal,
    doCancel,
    executeCancel,
    refetchCancelledBooking,
  };
}
