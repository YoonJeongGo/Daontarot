import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";
import { validateProfilePhone } from "@/lib/profile-validation";
import type { useReservationSchedule } from "./use-reservation-schedule";
import {
  createBookingAttempt,
  submitBookingAttempt,
  queryBookingAttempt,
  retryBookingAttempt,
  type BookingAttempt,
  type BookingCreateOutcome,
} from "@/lib/booking-create";

type SubmissionOptions = {
  userId?: string;
  schedule: ReturnType<typeof useReservationSchedule>;
  partySize: number;
  totalPrice: number | null;
  contact: string;
  onBooked: () => Promise<void>;
};

export function useReservationSubmission({
  userId,
  schedule,
  partySize,
  totalPrice,
  contact,
  onBooked,
}: SubmissionOptions) {
  const { tarotistId, date, time, offer } = schedule;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const [submitting, setSubmitting] = useState(false);
  const bookingInFlight = useRef(false);
  const [pendingAttempt, setPendingAttempt] = useState<BookingAttempt | null>(null);
  const [attemptNotice, setAttemptNotice] = useState<{ message: string; retry: boolean } | null>(
    null,
  );
  const [restrictedTarotist, setRestrictedTarotist] = useState<string | null>(null);

  const acceptOutcome = async (outcome: BookingCreateOutcome, attempt: BookingAttempt) => {
    if (!active.current) return;
    if (outcome.kind === "created" || outcome.kind === "existing") {
      setPendingAttempt(null);
      setAttemptNotice(null);
      if (outcome.priceChanged)
        toast.info(`저장된 예약 금액은 ${outcome.booking.price.toLocaleString()}원입니다.`);
      toast.success(
        outcome.kind === "created"
          ? "예약이 접수됐어요. 입금 안내를 확인해 주세요."
          : "저장된 예약을 확인했습니다.",
      );
      schedule.clearTime();
      // Profile failure cannot undo or misreport the saved booking.
      if (outcome.kind === "created" && attempt.contactPhone) {
        try {
          const { error } = await supabase
            .from("profiles")
            .update({ phone: attempt.contactPhone })
            .eq("user_id", attempt.actorId);
          if (error && active.current)
            toast.error("연락처가 프로필에 저장되지 않았어요. 마이페이지에서 저장해주세요.");
        } catch {
          if (active.current)
            toast.error("연락처가 프로필에 저장되지 않았어요. 마이페이지에서 저장해주세요.");
        }
      }
      await onBooked();
    } else if (outcome.kind === "rejected") {
      setPendingAttempt(null);
      setAttemptNotice(null);
      if (outcome.reason === "restricted") setRestrictedTarotist(attempt.counselorId);
      if (outcome.reason === "option") {
        schedule.refreshOffers();
      }
      toast.error(outcome.message);
    } else if (outcome.kind === "unknown" || outcome.kind === "mismatch") {
      setAttemptNotice({ message: outcome.message, retry: outcome.kind === "unknown" });
    }
  };
  const checkAttempt = async (retry = false) => {
    if (!pendingAttempt || bookingInFlight.current) return;
    bookingInFlight.current = true;
    setSubmitting(true);
    try {
      await acceptOutcome(
        await (retry ? retryBookingAttempt : queryBookingAttempt)(supabase, pendingAttempt, userId),
        pendingAttempt,
      );
    } finally {
      bookingInFlight.current = false;
      if (active.current) setSubmitting(false);
    }
  };
  const submit = async () => {
    if (bookingInFlight.current || pendingAttempt) return;
    if (!userId) {
      toast.error("로그인 후 예약할 수 있어요");
      return;
    }
    if (!tarotistId || !date || !time) {
      toast.error("상담일과 시간을 선택해주세요");
      return;
    }
    const contactErr = validateProfilePhone(contact);
    if (totalPrice === null) {
      toast.error("상담 인원과 금액을 확인해 주세요.");
      return;
    }
    if (contactErr) {
      toast.error(contactErr);
      return;
    }
    if (!schedule.isTimeAvailable(time)) {
      toast.error("선택한 시간을 다시 확인해주세요");
      return;
    }
    bookingInFlight.current = true;
    setSubmitting(true);
    try {
      const attempt = createBookingAttempt({
        actorId: userId,
        counselorId: tarotistId,
        optionId: offer.id,
        date,
        time,
        partySize,
        quotedPrice: totalPrice,
        contactPhone: contact,
      });
      setPendingAttempt(attempt);
      await acceptOutcome(await submitBookingAttempt(supabase, attempt, userId), attempt);
    } catch {
      if (active.current)
        toast.error("예약 정보를 저장하지 못했습니다. 입력 내용을 확인해 주세요.");
    } finally {
      bookingInFlight.current = false;
      if (active.current) setSubmitting(false);
    }
  };

  return { submitting, pendingAttempt, attemptNotice, restrictedTarotist, checkAttempt, submit };
}
