import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CalendarIcon, Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/lib/toast-dedupe";
import { sameSlot, slotProblem, rescheduleErrorMessage } from "@/lib/customer-reschedule";
import { loadActiveAvailability } from "@/lib/booking-availability-data";
import { loadOccupiedStarts, saveCheckoutSchedule } from "@/lib/reschedule-data";
import type { CheckoutBooking } from "@/lib/checkout-data";
import { format } from "date-fns";
import { Calendar as CalendarPicker } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  applyDateAvailability,
  dateBusinessWindows,
  isPastBookingSlot,
  kstCalendarDay,
  kstParts,
} from "@/lib/booking-slots";
import { useDateScheduleRules } from "@/lib/use-date-schedule-rules";
import { mergeBusinessHoursForDate, type RawAvailability } from "@/lib/merge-business-hours";

type Schedule = Pick<CheckoutBooking, "booking_date" | "booking_time">;

export function CheckoutSchedule({
  booking,
  userId,
  canEdit,
  onSaved,
}: {
  booking: Schedule & Pick<CheckoutBooking, "id" | "tarotist_id" | "duration_min">;
  userId?: string;
  canEdit: boolean;
  onSaved: (saved: Schedule) => void;
}) {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [editDate, setEditDate] = useState<Date | undefined>(undefined);
  const [editTime, setEditTime] = useState<string | null>(null);
  const [editBookedTimes, setEditBookedTimes] = useState<string[]>([]);
  const [editLoadingSlots, setEditLoadingSlots] = useState(false);
  const [editSlotsError, setEditSlotsError] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // 운영시간 요약 — /consult 와 동일한 머지 로직(@/lib/merge-business-hours)을
  // 사용해 동일한 값을 결제 단계에서도 노출한다.
  const [availability, setAvailability] = useState<
    Array<RawAvailability & { slot_duration_min: number }>
  >([]);

  const editDateKey = editDate ? format(editDate, "yyyy-MM-dd") : booking.booking_date;
  const dateSchedule = useDateScheduleRules(booking.tarotist_id, editDateKey);
  const bookingDateSchedule = useDateScheduleRules(booking.tarotist_id, booking.booking_date);
  const scheduleSlots =
    editDate && !dateSchedule.loading && !dateSchedule.error
      ? applyDateAvailability(
          availability,
          dateSchedule.rules.filter((rule) => rule.schedule_date === editDateKey),
          editDate.getDay(),
          booking.duration_min ?? 30,
        )
      : [];

  // 예약된 상담사의 운영시간 블록을 불러와 /consult 와 동일한 요약을 보여준다.
  useEffect(() => {
    const tarotistId = booking.tarotist_id;
    if (!tarotistId) {
      setAvailability([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const { data } = await loadActiveAvailability(tarotistId);
      if (cancelled) return;
      setAvailability(data ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [booking.tarotist_id]);

  // /consult 와 단일 소스(@/lib/merge-business-hours)를 공유 → 동일 입력 ⇒ 동일 출력.
  const mergedBusinessHours = mergeBusinessHoursForDate(
    booking.booking_date && !bookingDateSchedule.loading && !bookingDateSchedule.error
      ? dateBusinessWindows(
          availability,
          bookingDateSchedule.rules.filter((rule) => rule.schedule_date === booking.booking_date),
          new Date(`${booking.booking_date}T00:00:00Z`).getUTCDay(),
        )
      : [],
    booking.booking_date ?? null,
  );

  // 편집 모드를 켤 때 현재 예약값으로 초기화
  const openScheduleEdit = () => {
    setEditDate(new Date(booking.booking_date + "T00:00:00"));
    setEditTime(booking.booking_time.slice(0, 5));
    setEditingSchedule(true);
  };
  const closeScheduleEdit = () => {
    setEditingSchedule(false);
    setEditBookedTimes([]);
  };

  // 편집 중 선택한 날짜의 예약 슬롯 조회 — 본인 예약은 제외해
  // 사용자가 현재 시간을 그대로 유지할 수도 있도록 합니다.
  useEffect(() => {
    if (!editingSchedule || !booking.tarotist_id || !editDate) return;
    const dateStr = format(editDate, "yyyy-MM-dd");
    let cancelled = false;
    (async () => {
      setEditLoadingSlots(true);
      setEditSlotsError(false);
      const { data, error } = await loadOccupiedStarts(
        booking.tarotist_id!,
        dateStr,
        booking.duration_min ?? 30,
      );
      if (cancelled) return;
      setEditLoadingSlots(false);
      if (error) {
        setEditBookedTimes([]);
        setEditSlotsError(true);
        return;
      }
      const rows = (data ?? []) as Array<{ booking_time: string }>;
      const taken = rows.map((r) => r.booking_time.slice(0, 5));
      // 본인 예약 슬롯(같은 날짜·시간)은 booked에서 제외
      const ownTime = booking.booking_time.slice(0, 5);
      const filtered =
        dateStr === booking.booking_date ? taken.filter((t) => t !== ownTime) : taken;
      setEditBookedTimes(filtered);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    editingSchedule,
    editDate,
    booking.tarotist_id,
    booking.booking_date,
    booking.booking_time,
    booking.duration_min,
  ]);

  const saveSchedule = async () => {
    if (!userId || !editDate || !editTime) {
      toast.error("날짜와 시간을 선택해주세요");
      return;
    }
    const newDate = format(editDate, "yyyy-MM-dd");
    const newTime = `${editTime}:00`;
    // Checkout reports an unchanged slot first, even when availability is still loading.
    if (sameSlot(booking, newDate, editTime)) {
      toast.error("변경된 내용이 없어요");
      return;
    }
    const problem = slotProblem({
      booking,
      date: newDate,
      time: editTime,
      daySlots: scheduleSlots,
      bookedTimes: editBookedTimes,
    });
    if (problem === "past") {
      toast.error("지난 시간으로는 변경할 수 없어요");
      return;
    }
    if (
      editLoadingSlots ||
      dateSchedule.loading ||
      !!dateSchedule.error ||
      editSlotsError ||
      problem
    ) {
      toast.error("선택 가능한 시간을 다시 확인해주세요");
      return;
    }
    setEditSaving(true);
    const { data: saved, error } = await saveCheckoutSchedule(booking.id, userId, newDate, newTime);
    if (!active.current) return;
    setEditSaving(false);
    if (error) {
      toast.error(rescheduleErrorMessage(error.message, "일정 변경에 실패했어요"));
      return;
    }
    if (
      !saved ||
      saved.id !== booking.id ||
      saved.booking_date !== newDate ||
      saved.booking_time.slice(0, 5) !== editTime
    ) {
      toast.error("일정 변경 결과를 확인하지 못했어요. 새로고침 후 다시 확인해주세요.");
      return;
    }
    onSaved({ booking_date: saved.booking_date, booking_time: saved.booking_time });
    setEditingSchedule(false);
    toast.success("상담 일정이 변경되었습니다.");
  };

  return (
    <>
      {/* 운영시간 요약 — /consult 와 동일한 머지 로직으로 동일 값을 보장한다. */}
      <div
        data-testid="checkout-business-hours-summary"
        className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        <span>운영시간:</span>
        {mergedBusinessHours.length === 0 ? (
          <span data-testid="checkout-business-hours-empty">등록된 운영시간이 없습니다</span>
        ) : (
          mergedBusinessHours.map((r) => (
            <span
              key={`${r.start}-${r.end}`}
              data-testid={`business-hours-range-${r.start}-${r.end}`}
              className="px-2 py-0.5 rounded-md border border-gold/30 bg-gold/10 text-gold font-medium"
            >
              {r.start}–{r.end}
            </span>
          ))
        )}
      </div>

      {/* 상담 일정 변경 — 입금 보고 전 단계에서만 노출 */}
      {canEdit && (
        <div className="mt-4 pt-4 border-t border-border/50">
          {!editingSchedule ? (
            <Button
              variant="outline"
              size="sm"
              onClick={openScheduleEdit}
              className="border-gold/30 text-gold hover:bg-gold/10"
            >
              <Pencil className="h-3.5 w-3.5" />
              상담 일정 변경
            </Button>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                입금 전이라면 원하시는 시간으로 자유롭게 변경할 수 있어요. 이미 예약된 시간은 선택할
                수 없습니다.
              </p>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-muted-foreground">날짜</Label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        className={cn(
                          "mt-1.5 w-full justify-start text-left font-normal",
                          !editDate && "text-muted-foreground",
                        )}
                      >
                        <CalendarIcon className="h-4 w-4" />
                        {editDate ? format(editDate, "yyyy-MM-dd (EEE)") : "날짜 선택"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <CalendarPicker
                        mode="single"
                        selected={editDate}
                        onSelect={(d) => {
                          setEditDate(d);
                          setEditTime(null);
                        }}
                        disabled={(date) => {
                          const today = kstCalendarDay();
                          today.setHours(0, 0, 0, 0);
                          return date < today;
                        }}
                        initialFocus
                        className={cn("p-3 pointer-events-auto")}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">시간</Label>
                  <div className="mt-1.5 grid grid-cols-4 gap-1.5 max-h-44 overflow-y-auto pr-1">
                    {editLoadingSlots || dateSchedule.loading ? (
                      <div className="col-span-4 flex items-center justify-center py-4">
                        <Loader2 className="h-4 w-4 animate-spin text-gold" />
                      </div>
                    ) : dateSchedule.error ? (
                      <p role="alert" className="col-span-4 text-sm text-destructive">
                        {dateSchedule.error}{" "}
                        <button type="button" className="underline" onClick={dateSchedule.retry}>
                          다시 확인
                        </button>
                      </p>
                    ) : editSlotsError ? (
                      <p className="col-span-4 text-sm text-destructive">
                        예약 가능 시간을 불러오지 못했습니다. 잠시 후 다시 열어주세요.
                      </p>
                    ) : scheduleSlots.length === 0 ? (
                      <p className="col-span-4 text-sm text-muted-foreground">
                        이 날짜에는 등록된 예약 가능 시간이 없습니다.
                      </p>
                    ) : (
                      scheduleSlots.map((t) => {
                        const taken =
                          editBookedTimes.includes(t) ||
                          isPastBookingSlot(
                            editDate ? format(editDate, "yyyy-MM-dd") : kstParts().dateKey,
                            t,
                          );
                        const selected = editTime === t;
                        return (
                          <button
                            type="button"
                            key={t}
                            disabled={taken}
                            onClick={() => setEditTime(t)}
                            data-testid={`edit-slot-${t}`}
                            className={cn(
                              "rounded-md border px-2 py-1.5 text-xs transition-colors",
                              taken
                                ? "border-border/40 text-muted-foreground/40 line-through cursor-not-allowed"
                                : selected
                                  ? "border-gold bg-gold/15 text-gold"
                                  : "border-border hover:border-gold/40 hover:bg-gold/5",
                            )}
                          >
                            {t}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="ghost" size="sm" onClick={closeScheduleEdit} disabled={editSaving}>
                  취소
                </Button>
                <Button
                  variant="gold"
                  size="sm"
                  onClick={saveSchedule}
                  disabled={editSaving || !editDate || !editTime}
                >
                  {editSaving ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                  변경 저장
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
