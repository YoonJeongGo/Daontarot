import { supabase } from "@/integrations/supabase/client";
import { blockingSettingsChange } from "@/lib/booking-availability-data";
import { loadDateScheduleRules } from "@/lib/use-date-schedule-rules";
import { loadCounselorSchedulePreview } from "@/lib/schedule-preview";
import type {
  BookingInfo,
  CalendarBooking,
  CalendarChange,
  CalendarFilters,
} from "@/lib/teacher-calendar";

export type TarotistRow = { id: string; name: string; ownerId: string };

export async function loadScheduleProfiles(ownerId: string): Promise<TarotistRow[]> {
  const { data, error } = await supabase
    .from("tarotists")
    .select("id, name, user_id")
    .eq("user_id", ownerId)
    .order("name")
    .order("id");
  if (error || !data || data.some((row) => row.user_id !== ownerId)) {
    throw new Error("PROFILE_LOOKUP_FAILED");
  }

  return data.map(({ id, name }) => ({ id, name, ownerId }));
}

export async function loadTeacherHours(tarotistId: string) {
  const { data: avail, error: scheduleError } = await supabase
    .from("tarotist_availability")
    .select("id, tarotist_id, day_of_week, start_time, end_time, slot_duration_min, is_active")
    .eq("tarotist_id", tarotistId)
    .order("day_of_week")
    .order("start_time");
  if (scheduleError || !avail) throw new Error("SCHEDULE_LOOKUP_FAILED");

  return avail;
}

export async function loadBookingStats(tarotistId: string) {
  const { data: s } = await supabase.rpc("get_tarotist_booking_stats", {
    _tarotist_id: tarotistId,
  });
  const row = Array.isArray(s) ? s[0] : s;

  return row
    ? {
        total: Number(row.total_bookings ?? 0),
        paid: Number(row.paid_bookings ?? 0),
        completed: Number(row.completed_bookings ?? 0),
      }
    : null;
}

export type TrackedEvents = { created: boolean; paid: boolean; completed: boolean };
export function watchBookingStats(
  tarotistId: string,
  trackedEvents: TrackedEvents,
  refresh: () => void,
) {
  const channel = supabase
    .channel(`tarotist-bookings-${tarotistId}`)
    .on<CalendarBooking>(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "bookings",
        filter: `tarotist_id=eq.${tarotistId}`,
      },
      (payload) => {
        const newStatus = "status" in payload.new ? payload.new.status : undefined;
        const oldStatus = "status" in payload.old ? payload.old.status : undefined;
        const eventType = payload?.eventType;

        // 예약 생성: INSERT 이벤트
        const isCreated = eventType === "INSERT";
        // 입금 확인: status 가 confirmed 로 전환되는 경우
        const isPaid =
          eventType === "UPDATE" && newStatus === "confirmed" && oldStatus !== "confirmed";
        // 완료: status 가 completed 로 전환되는 경우
        const isCompleted =
          (eventType === "UPDATE" || eventType === "INSERT") &&
          newStatus === "completed" &&
          oldStatus !== "completed";

        const shouldRefresh =
          (isCreated && trackedEvents.created) ||
          (isPaid && trackedEvents.paid) ||
          (isCompleted && trackedEvents.completed);

        if (shouldRefresh) refresh();
      },
    )
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

export function loadCalendarBookings(tarotistId: string, todayStr: string) {
  return supabase
    .from("bookings")
    .select("booking_date, booking_time, status, depositor_name, duration_min, party_size, price")
    .eq("tarotist_id", tarotistId)
    .gte("booking_date", todayStr)
    .neq("status", "cancelled");
}

export function watchCalendarBookings(
  tarotistId: string,
  onChange: (change: CalendarChange) => void,
  onSettings: () => void,
) {
  const channel = supabase
    .channel(`availability-preview-bookings-${tarotistId}`)
    .on<CalendarBooking>(
      "postgres_changes",
      { event: "*", schema: "public", table: "bookings", filter: `tarotist_id=eq.${tarotistId}` },
      onChange,
    )
    .on("postgres_changes", blockingSettingsChange, onSettings)
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

export function loadMonthRules(tarotistId: string, from: string, to: string) {
  return loadDateScheduleRules(supabase, tarotistId, from, to);
}
export function loadDayPreview(
  tarotistId: string,
  date: string,
  bookings: Map<string, BookingInfo>,
) {
  return loadCounselorSchedulePreview(supabase, tarotistId, date, bookings);
}

export async function saveExportHistory(
  ownerId: string | undefined,
  isActive: () => boolean,
  filters: CalendarFilters,
  params: {
    kind: "selected" | "week" | "range";
    format: "csv" | "pdf";
    title: string;
    filename: string;
    content: string;
    rowCount: number;
  },
) {
  const { depositorSearch, availableOnly, statusFilter, timeFrom, timeTo } = filters;
  try {
    if (!isActive() || !ownerId) return;
    const { data: u } = await supabase.auth.getUser();
    const userId = u?.user?.id;
    if (!isActive() || !userId || userId !== ownerId) return;
    await supabase.from("export_history").insert({
      user_id: userId,
      kind: params.kind,
      format: params.format,
      title: params.title,
      filename: params.filename,
      content: params.content,
      row_count: params.rowCount,
      filters: {
        depositorSearch: depositorSearch.trim() || null,
        availableOnly,
        statuses: statusFilter ? Array.from(statusFilter) : null,
        timeFrom: timeFrom || null,
        timeTo: timeTo || null,
      },
    });
  } catch {
    // 이력 저장 실패는 무시 (사용자 다운로드는 이미 완료됨)
  }
}
