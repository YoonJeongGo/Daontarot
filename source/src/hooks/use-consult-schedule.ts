import { useCallback, useEffect, useState } from "react";
import { addMonths, eachDayOfInterval, endOfMonth, format } from "date-fns";
import {
  applyDateAvailability,
  bookingTimeFilter,
  dateBusinessWindows,
  kstParts,
  isPastBookingSlot,
} from "@/lib/booking-slots";
import { useDateScheduleRules, weekDateRange } from "@/lib/use-date-schedule-rules";
import { consultPrefillWeekOffset } from "@/lib/consult-navigation";
import { useActiveAvailability, useBookedSlots } from "@/hooks/use-consult-availability";
import { mergeBusinessHoursForDate } from "@/lib/merge-business-hours";

// Calendar navigation and the customer's draft survive a counselor change. Only
// explicit changes of the public route restore the draft from the URL.
export function useConsultCalendar(initialDate?: string | null, initialTime?: string) {
  const [weekOffset, setWeekOffset] = useState(() => consultPrefillWeekOffset(initialDate));
  const [monthStart, setMonthStart] = useState<string | null>(null);
  const todayKey = kstParts().dateKey;
  const currentMonthStart = todayKey.slice(0, 7) + "-01";
  const visibleRange = monthStart
    ? { from: monthStart, to: format(endOfMonth(new Date(monthStart + "T12:00:00")), "yyyy-MM-dd") }
    : weekDateRange(weekOffset);

  const [selectedDate, setSelectedDate] = useState<string | null>(initialDate ?? null);
  const [selectedTime, setSelectedTime] = useState<string | null>(initialTime ?? null);
  // 예약 시작시간/예약 종료시간 필터 — 노출할 시간대를 좁혀줍니다.
  const [timeFrom, setTimeFrom] = useState<string>("");
  const [timeTo, setTimeTo] = useState<string>("");

  const days = eachDayOfInterval({
    start: new Date(visibleRange.from + "T12:00:00"),
    end: new Date(visibleRange.to + "T12:00:00"),
  });
  const browseCalendar = (step: -1 | 1) => {
    if (monthStart) {
      setMonthStart(format(addMonths(days[0], step), "yyyy-MM-01"));
    } else {
      setWeekOffset((week) => Math.max(0, week + step));
    }
  };

  const restore = useCallback(
    (date: string | undefined, time: string | undefined, dateChanged: boolean) => {
      if (dateChanged && date) {
        const target = date < todayKey ? todayKey : date;
        setMonthStart((current) => current && target.slice(0, 7) + "-01");
      }
      setSelectedDate(date ?? null);
      setSelectedTime(time ?? null);
      setWeekOffset(consultPrefillWeekOffset(date));
    },
    [todayKey],
  );

  const chooseDate = useCallback((date: string | null) => {
    setSelectedDate(date);
    setSelectedTime(null);
    setTimeFrom("");
    setTimeTo("");
  }, []);

  return {
    selectedDate,
    selectedTime,
    chooseDate,
    chooseTime: setSelectedTime,
    restore,
    range: {
      todayKey,
      visibleRange,
      monthStart,
      days,
      browseCalendar,
      atStart: monthStart ? monthStart <= currentMonthStart : weekOffset === 0,
      showWeek() {
        if (!monthStart) return;
        setWeekOffset(consultPrefillWeekOffset(selectedDate ?? monthStart));
        setMonthStart(null);
      },
      showMonth() {
        if (monthStart) return;
        const anchor = selectedDate && selectedDate >= todayKey ? selectedDate : visibleRange.from;
        setMonthStart(anchor.slice(0, 7) + "-01");
      },
    },
    filters: {
      timeFrom,
      timeTo,
      setBoundary(boundary: "from" | "to", value: string) {
        if (boundary === "from") setTimeFrom(value);
        else setTimeTo(value);
        setSelectedTime(null);
      },
      clear() {
        setTimeFrom("");
        setTimeTo("");
      },
    },
  };
}

export function useConsultSchedule(
  selected: string | null,
  calendar: ReturnType<typeof useConsultCalendar>,
) {
  const { selectedDate, selectedTime, chooseDate, chooseTime, range, filters } = calendar;
  const { timeFrom, timeTo } = filters;
  const { todayKey, visibleRange, monthStart, days } = range;
  const dateSchedule = useDateScheduleRules(selected, selectedDate, visibleRange);
  const { availability, weeklyStatus, loadingAvailability, retryWeekly } =
    useActiveAvailability(selected);
  const {
    invalid: timeRangeInvalid,
    from: filterFrom,
    to: filterTo,
  } = bookingTimeFilter(timeFrom, timeTo);

  const { bookedTimes, loadingSlots, slotError, retrySlots } = useBookedSlots(
    selected,
    selectedDate,
    filterFrom,
    filterTo,
  );
  const scheduleReady = weeklyStatus === "ready" && !dateSchedule.loading && !dateSchedule.error;
  const rulesForDate = (date: string) =>
    dateSchedule.rules.filter((rule) => rule.schedule_date === date);
  const slotsForDate = (date: string, weekday: number) =>
    applyDateAvailability(availability, rulesForDate(date), weekday);
  const daySlots =
    selectedDate && scheduleReady
      ? slotsForDate(selectedDate, new Date(selectedDate + "T00:00:00").getDay())
      : [];
  const selectedDateIsDayOff = !!selectedDate && scheduleReady && daySlots.length === 0;

  const visibleSlots = daySlots.filter(
    (slot) => (!filterFrom || slot >= filterFrom) && (!filterTo || slot <= filterTo),
  );

  // 선택된 날짜(요일) 의 운영시간을 병합/중복 제거해 사용자에게 요약 노출.
  // - 같은 요일에 등록된 여러 블록이 겹치거나 맞붙어 있으면 하나의 구간으로 합친다.
  // - 운영자가 admin 에서 블록을 늘리거나 줄여도 이 요약은 즉시 그 결과를 반영한다.
  // /checkout 의 운영시간 요약과 단일 소스를 공유한다.
  const mergedBusinessHours = mergeBusinessHoursForDate(
    selectedDate && scheduleReady
      ? dateBusinessWindows(
          availability,
          rulesForDate(selectedDate),
          new Date(`${selectedDate}T00:00:00Z`).getUTCDay(),
        )
      : [],
    selectedDate,
  );

  // 휴무일은 초기화하되, 요청한 시각을 다른 시각으로 바꾸지 않는다.
  // 선택한 시각이 운영 시간과 맞지 않으면 아래에서 직접 다시 선택하도록 안내한다.
  useEffect(() => {
    if (selectedDateIsDayOff && (availability.length > 0 || dateSchedule.rules.length > 0)) {
      chooseDate(null);
    }
  }, [selectedDateIsDayOff, selectedDate, availability, dateSchedule.rules, chooseDate]);

  // 그레이아웃 판정용 헬퍼.
  //  - 과거 날짜는 항상 선택 불가.
  //  - 선택된 상담사의 가용 요일에 포함되지 않는 날짜도 선택 불가
  //    (availability 가 아직 로드되지 않은 경우는 비활성으로 처리하지 않음).
  // 상담사 선택 후 가용시간 데이터가 한 건도 없는 상태 (로딩 완료 후)
  const noAvailabilityForTarotist =
    !!selected &&
    scheduleReady &&
    availability.length === 0 &&
    !dateSchedule.rules.some((rule) => rule.kind === "override");

  // 같은 날(오늘) 선택 시 이미 지나간 시간은 후보에서 제외.
  const nowHHMM = kstParts().time;
  const isToday = selectedDate === todayKey;
  const pastSlotsCount = isToday ? daySlots.filter((s) => s <= nowHHMM).length : 0;

  // 최종 후보: 운영시간/필터 통과 + 지나간 시간 제외 + 예약된 시간 제외.
  const availableSlots = visibleSlots.filter((s) => {
    if (loadingSlots || slotError) return false;
    if (isPastBookingSlot(selectedDate ?? "", s)) return false;
    if (bookedTimes.includes(s)) return false;
    return true;
  });
  const checkingSchedule = loadingSlots || loadingAvailability || dateSchedule.loading;
  const scheduleError = slotError || weeklyStatus === "error" || !!dateSchedule.error;
  const selectedSlotReady = !!selectedTime && availableSlots.includes(selectedTime);
  const hiddenBookedCount = visibleSlots.filter((s) => bookedTimes.includes(s)).length;

  const scheduleLoading = loadingAvailability || dateSchedule.loading;
  const scheduleUnavailable = scheduleLoading || weeklyStatus === "error" || !!dateSchedule.error;
  const dates = days.map((date) => {
    // Match the local day/weekday labels. UTC slicing can shift a Korean calendar date.
    const key = format(date, "yyyy-MM-dd");
    const isPast = key < todayKey;
    const noAvailability =
      !isPast &&
      scheduleReady &&
      (monthStart !== null ||
        availability.length > 0 ||
        dateSchedule.rules.some((rule) => rule.schedule_date === key)) &&
      slotsForDate(key, date.getDay()).length === 0;
    const disabled = isPast || scheduleUnavailable || noAvailability;

    return { date, key, isPast, disabled, noAvailability, isSelected: selectedDate === key };
  });

  return {
    checkingSchedule,
    scheduleError,
    selectedSlotReady,
    // Re-check local time at submit even if the page did not render in the meantime.
    canSubmit: () =>
      selectedSlotReady &&
      !!selectedDate &&
      !!selectedTime &&
      !isPastBookingSlot(selectedDate, selectedTime),
    calendar: {
      range,
      dates,
      chooseDate,
      scheduleLoading,
      weeklyStatus,
      retryWeekly,
      dateError: dateSchedule.error,
      retryDates: dateSchedule.retry,
      noAvailabilityForTarotist,
    },
    times: {
      selectedDate,
      selectedTime,
      chooseTime,
      filters,
      timeRangeInvalid,
      selectedDateIsDayOff,
      mergedBusinessHours,
      slotError,
      retrySlots,
      loadingSlots,
      isToday,
      pastSlotsCount,
      hiddenBookedCount,
      availableSlots,
      hasAvailability: availability.length > 0,
      hasHours: daySlots.length > 0,
    },
  };
}

export type ConsultScheduleState = ReturnType<typeof useConsultSchedule>;
