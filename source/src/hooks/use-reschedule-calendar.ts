import { useCallback, useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { useRescheduleSlots } from "@/hooks/use-reschedule-slots";
import { useDateScheduleRules } from "@/lib/use-date-schedule-rules";
import type { BookingForChange } from "@/lib/account-bookings";
import {
  applyDateAvailability,
  isPastBookingSlot,
  kstCalendarDay,
  kstParts,
} from "@/lib/booking-slots";
import { sameSlot, slotProblem } from "@/lib/customer-reschedule";

const MANUAL_RESET_DELAY_MS = 350;
type Selection = { time: string | null; manual: boolean };
const emptySelection: Selection = { time: null, manual: false };

// A booking's own slot can stay selected even when the public calendar reports it as booked.
function describeSlot(
  booking: BookingForChange,
  date: string,
  time: string,
  bookedTimes: string[],
) {
  const isOwn = sameSlot(booking, date, time);
  const isBooked = !isOwn && bookedTimes.includes(time);
  const past = isPastBookingSlot(date, time);
  return { time, isOwn, isBooked, past, isDisabled: isBooked || past };
}

// Keep the draft on the account/booking page so navigating to history and back preserves it.
export function useRescheduleCalendar(booking: BookingForChange | null) {
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selection, setSelection] = useState(emptySelection);
  const { time: selectedTime, manual: timeManuallySelected } = selection;
  const slots = useRescheduleSlots(booking, selectedDate);
  const { availability, bookedTimes, loadingSlots } = slots;
  const [resettingManual, setResettingManual] = useState(false);
  const [hideUnavailableSlots, setHideUnavailableSlots] = useState(true);
  const { rules, loading, error, retry } = useDateScheduleRules(
    booking?.tarotist_id,
    selectedDate,
    weekOffset,
  );
  const duration = booking?.duration_min ?? 30;
  const timesFor = useCallback(
    (date: string) => {
      if (loading || error) return [];
      return applyDateAvailability(
        availability,
        rules.filter((rule) => rule.schedule_date === date),
        new Date(date + "T00:00:00").getDay(),
        duration,
      );
    },
    [availability, rules, loading, error, duration],
  );

  const today = kstCalendarDay();
  const todayKey = kstParts().dateKey;
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() + weekOffset * 7 + index);
    const key = format(date, "yyyy-MM-dd");
    const past = key < todayKey;
    const noAvailability = !past && timesFor(key).length === 0;
    return { date, key, past, noAvailability, disabled: past || noAvailability };
  });

  const daySlots = useMemo(
    () => (selectedDate ? timesFor(selectedDate) : []),
    [selectedDate, timesFor],
  );

  // Reconcile only on a schedule update. A manual reset on its own must not be mistaken for one.
  useEffect(() => {
    if (!booking || !selectedDate || loadingSlots || !daySlots.length) return;
    const available = daySlots.filter(
      (time) => !describeSlot(booking, selectedDate, time, bookedTimes).isDisabled,
    );
    setSelection((previous) => {
      if (previous.time && available.includes(previous.time)) return previous;
      const time = available[0] ?? null;
      return !previous.manual && previous.time === time ? previous : { time, manual: false };
    });
  }, [booking, selectedDate, bookedTimes, loadingSlots, daySlots]);

  useEffect(() => {
    if (!resettingManual) return;
    const timer = window.setTimeout(() => {
      setSelection(emptySelection);
      setResettingManual(false);
    }, MANUAL_RESET_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [resettingManual]);

  const visibleTimes =
    booking && selectedDate
      ? daySlots
          .map((time) => describeSlot(booking, selectedDate, time, bookedTimes))
          .filter((slot) => !hideUnavailableSlots || !slot.isDisabled || slot.isOwn)
      : [];

  const selectedProblem = () => {
    if (!booking || !selectedDate || !selectedTime) return "missing";
    return slotProblem({ booking, date: selectedDate, time: selectedTime, daySlots, bookedTimes });
  };

  return {
    selectedDate,
    selectedTime,
    selectedProblem,
    isOnline: slots.isOnline,
    week: {
      days,
      error,
      retry,
      first: weekOffset === 0,
      previous: () => setWeekOffset((week) => Math.max(0, week - 1)),
      next: () => setWeekOffset((week) => week + 1),
      choose: (date: string) => {
        setSelectedDate(date);
        setSelection((previous) => (previous.manual ? previous : emptySelection));
      },
    },
    times: {
      slots,
      visibleTimes,
      hasHours: daySlots.length > 0,
      hideUnavailableSlots,
      setHideUnavailableSlots,
      timeManuallySelected,
      resettingManual,
      reset: () => setResettingManual(true),
      choose: (time: string) => setSelection({ time, manual: true }),
    },
  };
}

export type RescheduleCalendarState = ReturnType<typeof useRescheduleCalendar>;
