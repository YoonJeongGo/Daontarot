import { useEffect, useRef, useState } from "react";
import {
  loadActiveAvailability,
  loadBlockingSettings,
  loadBookedSlots,
  watchBlockingSettings,
} from "@/lib/booking-availability-data";
import { normalizeTime, type WeeklyAvailability } from "@/lib/booking-slots";
import { toast } from "@/lib/toast-dedupe";

export function useActiveAvailability(selected: string | null) {
  const [availability, setAvailability] = useState<WeeklyAvailability[]>([]);
  // availability 로딩 여부 — "아직 안 옴" 과 "0건" 을 UI 에서 구분하기 위함.
  const [weeklyStatus, setWeeklyStatus] = useState<"ready" | "loading" | "error">("ready");
  const [weeklyRetry, setWeeklyRetry] = useState(0);
  const loadingAvailability = weeklyStatus === "loading";
  // 상담사 변경 시 가용시간 로드
  useEffect(() => {
    let current = true;
    if (!selected) {
      setAvailability([]);
      setWeeklyStatus("ready");
      return;
    }
    const fetchAvailability = async () => {
      setWeeklyStatus("loading");

      const { data, error } = await loadActiveAvailability(selected);
      if (!current) return;
      if (error) throw error;
      setAvailability(data ?? []);
      setWeeklyStatus("ready");
    };
    void fetchAvailability().catch(() => {
      if (!current) return;
      setWeeklyStatus("error");
      setAvailability([]);
      toast.error("가용시간을 불러오지 못했어요");
    });
    return () => {
      current = false;
    };
  }, [selected, weeklyRetry]);

  return {
    availability,
    weeklyStatus,
    loadingAvailability,
    retryWeekly: () => setWeeklyRetry((n) => n + 1),
  };
}

/** Refresh occupied starts on every settings event. Only the settings read is debounced. */
export function useBookedSlots(
  selected: string | null,
  selectedDate: string | null,
  filterFrom: string | null,
  filterTo: string | null,
) {
  const [bookedTimes, setBookedTimes] = useState<string[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotError, setSlotError] = useState(false);
  // 설정값이 같아도 변경 이벤트가 오면 현재 날짜의 점유 시간을 다시 조회한다.
  const [slotRefetchTick, setSlotRefetchTick] = useState(0);
  const hasSelection = useRef(false);
  useEffect(() => {
    hasSelection.current = !!selected && !!selectedDate;
  }, [selected, selectedDate]);

  // BLOCKING status 목록 로드 (app_settings)
  useEffect(() => {
    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSerialized: string | null = null;
    let lastUpdatedAt: string | null = null;
    const fetchBlocking = async () => {
      const { data } = await loadBlockingSettings();
      if (cancelled) return;
      // updated_at 이 동일하면 변경 없음 — 스킵
      const updatedAt = (data?.updated_at ?? null) as string | null;
      if (updatedAt && updatedAt === lastUpdatedAt) return;
      lastUpdatedAt = updatedAt;
      const next =
        Array.isArray(data?.value) && data.value.length > 0
          ? (data.value as string[])
          : ["pending_payment", "confirmed"];
      // 동일한 값이면 setState 생략 (중복 제거)
      const serialized = JSON.stringify([...next].sort());
      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      setSlotRefetchTick((n) => n + 1);
    };
    const scheduleFetch = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        fetchBlocking();
      }, 200);
    };
    fetchBlocking();
    const stop = watchBlockingSettings(() => {
      if (cancelled) return;
      scheduleFetch();
      if (hasSelection.current) setSlotRefetchTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      stop();
    };
  }, []);

  // 날짜 선택 시 예약된 슬롯 로드
  useEffect(() => {
    let current = true;
    if (!selected || !selectedDate) {
      setBookedTimes([]);
      return;
    }
    const fetchBooked = async () => {
      setLoadingSlots(true);
      setSlotError(false);

      const { data, error } = await loadBookedSlots(selected, selectedDate, filterFrom, filterTo);
      if (!current) return;
      setLoadingSlots(false);
      if (error) {
        setBookedTimes([]);
        setSlotError(true);
      } else {
        setBookedTimes((data ?? []).map((row) => normalizeTime(row.booking_time)));
      }
    };
    void fetchBooked().catch(() => {
      if (current) {
        setLoadingSlots(false);
        setSlotError(true);
      }
    });
    return () => {
      current = false;
    };
  }, [selected, selectedDate, slotRefetchTick, filterFrom, filterTo]);

  return {
    bookedTimes,
    loadingSlots,
    slotError,
    retrySlots: () => setSlotRefetchTick((n) => n + 1),
  };
}
