import { useEffect, useState } from "react";
import {
  loadRescheduleSlots,
  loadWeeklyAvailability,
  type SlotRetry,
  type SlotsError,
} from "@/lib/reschedule-slots";
import type { WeeklyAvailability } from "@/lib/booking-slots";
import type { BookingForChange } from "@/lib/account-bookings";
import { toast } from "@/lib/toast-dedupe";

export type RescheduleSlots = ReturnType<typeof useRescheduleSlots>;

export function useRescheduleSlots(
  booking: Pick<BookingForChange, "tarotist_id" | "duration_min"> | null,
  selectedDate: string | null,
) {
  const [availability, setAvailability] = useState<WeeklyAvailability[]>([]);
  const [bookedTimes, setBookedTimes] = useState<string[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<SlotsError | null>(null);
  const [retryInfo, setRetryInfo] = useState<SlotRetry | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const [reload, setReload] = useState(0);
  const [isOnline, setIsOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine,
  );

  useEffect(() => {
    if (!booking) return;
    let cancelled = false;
    void loadWeeklyAvailability(booking.tarotist_id).then(({ data, error }) => {
      if (cancelled) return;
      if (error) toast.error("가용시간을 불러오지 못했어요");
      else setAvailability(data ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [booking]);

  useEffect(() => {
    const online = () => {
      setIsOnline(true);
      setReload((n) => n + 1);
    };
    const offline = () => setIsOnline(false);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, []);

  useEffect(() => {
    setRetryInfo(null);
    setSlotsError(null);
    if (!booking || !selectedDate) {
      setBookedTimes([]);
      setLoadingSlots(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoadingSlots(true);
    void loadRescheduleSlots(
      booking.tarotist_id,
      selectedDate,
      booking.duration_min ?? 30,
      signal,
      setRetryInfo,
    )
      .then((result) => {
        if (signal.aborted || !result) return;
        setBookedTimes(result.bookedTimes);
        setSlotsError(result.slotsError);
      })
      .finally(() => {
        if (signal.aborted) return;
        setLoadingSlots(false);
        setRetryInfo(null);
      });
    return () => controller.abort();
  }, [booking, selectedDate, reload]);

  // 다음 자동 재시도까지 남은 초를 1초 간격으로 갱신한다.
  useEffect(() => {
    const target = retryInfo?.nextRetryAt;
    if (!target) {
      setRetryCountdown(0);
      return;
    }
    const tick = () => {
      const remainingMs = target - Date.now();
      setRetryCountdown(Math.max(0, Math.ceil(remainingMs / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [retryInfo?.nextRetryAt]);

  return {
    availability,
    bookedTimes,
    loadingSlots,
    slotsError,
    slotsFallback: !!slotsError,
    retryInfo,
    retryCountdown,
    isOnline,
    fetchSlots: () => setReload((n) => n + 1),
  };
}
