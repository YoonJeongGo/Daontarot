import { useEffect, useState } from "react";
import { loadBlockingSettings } from "@/lib/booking-availability-data";
import { applyBookingChange, indexBookings, type BookingInfo } from "@/lib/teacher-calendar";
import { loadCalendarBookings, watchCalendarBookings } from "@/lib/teacher-schedule-data";

export function useCalendarBookings(tarotistId: string, todayStr: string) {
  const [bookingMap, setBookingMap] = useState<Map<string, BookingInfo>>(new Map());
  // 현재 적용 중인 BLOCKING status 목록 (UI 노출용)
  const [blockingList, setBlockingList] = useState<string[]>(["pending_payment", "confirmed"]);

  // 오늘 이후의 예약을 가져와 집합으로 보관 (취소 제외)
  useEffect(() => {
    if (!tarotistId) return;
    let cancelled = false;
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSettingUpdatedAt: string | null = null;
    const load = async () => {
      const { data: setting } = await loadBlockingSettings();
      if (cancelled) return;
      const settingUpdatedAt = (setting?.updated_at ?? null) as string | null;
      // updated_at 이 동일하면 BLOCKING/UI 상태 갱신 스킵 (예약 재조회는 계속 수행)
      if (!settingUpdatedAt || settingUpdatedAt !== lastSettingUpdatedAt) {
        lastSettingUpdatedAt = settingUpdatedAt;
        setBlockingList(["pending_payment", "confirmed", "completed"]);
      }

      const { data } = await loadCalendarBookings(tarotistId, todayStr);
      if (!cancelled) setBookingMap(indexBookings(data ?? []));
    };
    const scheduleReload = () => {
      if (cancelled) return;
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        load();
      }, 200);
    };

    void load();
    const stop = watchCalendarBookings(
      tarotistId,
      (change) => {
        if (cancelled) return;
        setBookingMap((prev) => applyBookingChange(prev, change));
        scheduleReload();
      },
      scheduleReload,
    );
    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      stop();
    };
  }, [tarotistId, todayStr]);
  return { bookingMap, blockingList };
}
