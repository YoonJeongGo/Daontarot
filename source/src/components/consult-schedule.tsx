import { format } from "date-fns";
import { Clock, ChevronLeft, ChevronRight } from "lucide-react";
import type { ConsultScheduleState } from "@/hooks/use-consult-schedule";
import { BOOKING_DURATION_MIN } from "@/lib/booking-price";
import { WEEKDAY_LABELS } from "@/lib/format-booking-date";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type SelectSchedule = (change: { date?: string; time?: string }) => void;

export function ConsultSchedule({
  schedule,
  retainSelection,
}: {
  schedule: ConsultScheduleState;
  retainSelection: SelectSchedule;
}) {
  return (
    <section className="mb-12 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <h2 className="font-display text-xl font-semibold mb-4 flex items-center gap-2">
        <span className="w-7 h-7 rounded-full bg-gold-gradient text-gold-foreground text-sm flex items-center justify-center font-semibold">
          2
        </span>
        날짜와 시간 선택
      </h2>

      <div className="@container rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5">
        <ConsultDates calendar={schedule.calendar} retainSelection={retainSelection} />
        {schedule.times.selectedDate && (
          <ConsultTimes times={schedule.times} retainSelection={retainSelection} />
        )}
      </div>
    </section>
  );
}

function ConsultDates({
  calendar,
  retainSelection,
}: {
  calendar: ConsultScheduleState["calendar"];
  retainSelection: SelectSchedule;
}) {
  const {
    range,
    dates,
    chooseDate,
    scheduleLoading,
    weeklyStatus,
    retryWeekly,
    dateError,
    retryDates,
    noAvailabilityForTarotist,
  } = calendar;
  const { monthStart, days, browseCalendar, todayKey } = range;
  return (
    <>
      <div role="group" aria-label="달력 보기" className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={!monthStart}
          onClick={range.showWeek}
          className="min-h-11 rounded-md border px-3 py-1.5 text-sm aria-pressed:border-gold aria-pressed:text-gold"
        >
          주간
        </button>
        <button
          type="button"
          aria-pressed={!!monthStart}
          onClick={range.showMonth}
          className="min-h-11 rounded-md border px-3 py-1.5 text-sm aria-pressed:border-gold aria-pressed:text-gold"
        >
          월간
        </button>
      </div>
      <div className="flex items-center justify-between mb-4">
        <button
          aria-label={monthStart ? "이전 달" : "이전 주"}
          onClick={() => browseCalendar(-1)}
          className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-accent/50 disabled:opacity-30"
          disabled={range.atStart}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span aria-live="polite" className="text-sm font-medium text-gold">
          {monthStart
            ? format(days[0], "yyyy년 M월")
            : `${format(days[0], "M월 d일")} – ${format(days[days.length - 1], "M월 d일")}`}
        </span>
        <button
          aria-label={monthStart ? "다음 달" : "다음 주"}
          onClick={() => browseCalendar(1)}
          className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-accent/50"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      <div
        className={`grid grid-cols-[repeat(auto-fit,minmax(2.5rem,1fr))] gap-1.5 mb-6 ${monthStart ? "@min-[22rem]:grid-cols-7" : ""}`}
        data-testid="consult-date-grid"
      >
        {monthStart &&
          Array.from({ length: days[0].getDay() }, (_, index) => (
            <span key={index} aria-hidden="true" className="hidden @min-[22rem]:block" />
          ))}
        {dates.map(({ date: d, key, isSelected, isPast, noAvailability, disabled }) => {
          return (
            <button
              key={key}
              data-date={key}
              aria-label={`${format(d, "yyyy년 M월 d일")} ${WEEKDAY_LABELS[d.getDay()]}요일${noAvailability ? " 휴무" : ""}`}
              aria-current={key === todayKey ? "date" : undefined}
              aria-pressed={isSelected}
              onClick={() => {
                if (disabled) return;
                chooseDate(key);
                retainSelection({ date: key, time: undefined });
              }}
              disabled={disabled}
              title={
                isPast
                  ? "지난 날짜는 선택할 수 없습니다"
                  : scheduleLoading
                    ? "일정을 확인하고 있어요"
                    : weeklyStatus === "error" || dateError
                      ? "일정을 다시 확인해주세요"
                      : noAvailability
                        ? "이 날짜는 상담 가능한 시간이 없습니다"
                        : undefined
              }
              className={`flex flex-col items-center justify-center py-3 rounded-lg border transition-all ${
                disabled
                  ? "border-border bg-muted/20 text-muted-foreground/60 cursor-not-allowed"
                  : isSelected
                    ? "border-gold bg-gold/15 text-gold"
                    : "border-border bg-secondary/30 hover:border-gold/40"
              }`}
            >
              <span className="text-xs text-muted-foreground">{WEEKDAY_LABELS[d.getDay()]}</span>
              <span className="font-display text-lg font-semibold">{d.getDate()}</span>
              {isSelected && (
                <span aria-hidden="true" className="text-xs font-semibold">
                  선택
                </span>
              )}
              {noAvailability && (
                <span className="mt-0.5 text-[9px] text-muted-foreground/70">휴무</span>
              )}
            </button>
          );
        })}
      </div>

      {weeklyStatus === "error" && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          기본 운영시간을 확인하지 못했습니다.{" "}
          <button type="button" onClick={retryWeekly} className="underline">
            운영시간 다시 확인
          </button>
        </p>
      )}
      {dateError && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {dateError}{" "}
          <button type="button" onClick={retryDates} className="underline">
            다시 확인
          </button>
        </p>
      )}
      {noAvailabilityForTarotist && (
        <p
          data-testid="consult-no-availability-notice"
          role="alert"
          className="mb-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
        >
          해당 타로 선생님은 아직 가용시간이 등록되지 않았어요. 다른 타로 선생님을 선택해 주세요.
        </p>
      )}
    </>
  );
}

function ConsultTimes({
  times,
  retainSelection,
}: {
  times: ConsultScheduleState["times"];
  retainSelection: SelectSchedule;
}) {
  const {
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
    hasAvailability,
    hasHours,
  } = times;
  const { timeFrom, timeTo } = filters;
  const changeBoundary = (boundary: "from" | "to", value: string) => {
    filters.setBoundary(boundary, value);
    if (selectedTime) retainSelection({ time: undefined });
  };
  if (!selectedDate) return null;
  return (
    <>
      <p className="text-sm text-gold mb-3 flex items-center gap-2">
        <Clock className="h-4 w-4" />
        상담 가능 시간
      </p>
      <div
        data-testid="consult-business-hours-summary"
        className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        <span>운영시간:</span>
        {mergedBusinessHours.length === 0 ? (
          <span data-testid="consult-business-hours-empty">등록된 운영시간이 없습니다</span>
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
      {selectedDateIsDayOff && (
        <p
          data-testid="consult-dayoff-notice"
          role="alert"
          className="mb-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
        >
          선택한 날짜는 휴무일입니다. 달력에서 다른 날짜를 선택해 주세요.
        </p>
      )}
      <p className="mb-2 text-sm" id="consult-filter-help">
        원하는 시작 시간대만 보기 (선택)
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-28 sm:max-w-44">
          <label htmlFor="consult-time-from" className="block text-xs text-muted-foreground mb-1">
            몇 시부터
          </label>
          <Input
            type="time"
            id="consult-time-from"
            aria-describedby={
              timeRangeInvalid ? "consult-filter-help consult-filter-error" : "consult-filter-help"
            }
            aria-invalid={timeRangeInvalid}
            data-testid="consult-time-from"
            value={timeFrom}
            disabled={selectedDateIsDayOff}
            onChange={(e) => changeBoundary("from", e.target.value)}
            className="bg-input/50 border-gold/40 px-1 sm:px-3"
          />
        </div>
        <div className="min-w-0 flex-1 basis-28 sm:max-w-44">
          <label htmlFor="consult-time-to" className="block text-xs text-muted-foreground mb-1">
            몇 시까지
          </label>
          <Input
            type="time"
            id="consult-time-to"
            aria-describedby={
              timeRangeInvalid ? "consult-filter-help consult-filter-error" : "consult-filter-help"
            }
            aria-invalid={timeRangeInvalid}
            data-testid="consult-time-to"
            value={timeTo}
            disabled={selectedDateIsDayOff}
            onChange={(e) => changeBoundary("to", e.target.value)}
            className="bg-input/50 border-gold/40 px-1 sm:px-3"
          />
        </div>
        {(timeFrom || timeTo) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={selectedDateIsDayOff}
            onClick={filters.clear}
          >
            시간 필터 초기화
          </Button>
        )}
      </div>
      {timeRangeInvalid && (
        <p
          id="consult-filter-error"
          data-testid="consult-time-range-invalid"
          role="alert"
          className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          시작시간이 종료시간보다 늦습니다. 범위를 수정할 때까지 예약 가능한 시간을 모두 보여
          드려요.
        </p>
      )}
      {slotError && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          예약된 시간을 확인하지 못했습니다. 확인 전에는 예약할 수 없습니다.{" "}
          <button type="button" className="underline" onClick={retrySlots}>
            다시 확인
          </button>
        </p>
      )}
      {/* 예약 가능 조건 요약 — 사용자가 슬롯을 클릭하기 전에 규칙을 한눈에 본다 */}
      <div
        data-testid="consult-availability-rules"
        className="mb-3 rounded-lg border border-gold/20 bg-secondary/20 px-3 py-2.5 text-xs text-muted-foreground"
      >
        <p>상담은 {BOOKING_DURATION_MIN}분이에요. 지난 시간과 이미 예약된 시간은 제외했어요.</p>
        <ul className="space-y-1 list-disc list-inside">
          {isToday && pastSlotsCount > 0 && (
            <li data-testid="consult-past-slots-hidden">
              오늘 기준으로 <span className="text-gold font-medium">{pastSlotsCount}개</span> 시간이
              이미 지나 숨겨졌어요.
            </li>
          )}
          {hiddenBookedCount > 0 && (
            <li data-testid="consult-booked-slots-hidden">
              이미 예약된 <span className="text-gold font-medium">{hiddenBookedCount}개</span>{" "}
              시간이 숨겨졌어요.
            </li>
          )}
        </ul>
      </div>
      <p className="mb-2 text-sm font-semibold" role="status">
        {format(new Date(selectedDate + "T12:00:00"), "yyyy년 M월 d일")} · 한국 시간
        {!loadingSlots &&
          !slotError &&
          availableSlots.length > 0 &&
          ` · ${availableSlots.length}개 가능`}
      </p>
      <div
        className="grid grid-cols-[repeat(auto-fit,minmax(4rem,1fr))] gap-2"
        role="group"
        aria-label="상담 시작 시간"
      >
        {availableSlots.length === 0 && (
          <p
            data-testid="consult-no-slots"
            role="status"
            className="col-span-full text-sm text-muted-foreground py-4 text-center"
          >
            {loadingSlots
              ? "예약된 시간을 확인하고 있습니다."
              : slotError
                ? "예약 가능 시간을 다시 확인해 주세요."
                : !hasAvailability
                  ? "해당 타로 선생님은 아직 가용시간이 등록되지 않았어요."
                  : !hasHours
                    ? "선택한 날짜는 휴무일입니다. 다른 날짜를 선택해주세요."
                    : hiddenBookedCount > 0
                      ? "선택한 시간대의 모든 시간이 이미 예약되었습니다. 다른 날짜나 시간대를 선택해주세요."
                      : "선택한 시간대에 예약 가능한 시간이 없습니다."}
          </p>
        )}
        {availableSlots.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={selectedTime === t}
            data-testid={`slot-${t}`}
            onClick={() => {
              chooseTime(t);
              retainSelection({ time: t });
            }}
            disabled={loadingSlots || selectedDateIsDayOff}
            className={`min-h-11 py-2.5 rounded-lg border text-sm transition-all ${
              selectedTime === t
                ? "border-gold bg-gold/15 text-gold font-medium"
                : "border-border bg-secondary/30 hover:border-gold/40"
            }`}
          >
            {selectedTime === t && <span aria-hidden="true">✓ </span>}
            {t}
          </button>
        ))}
      </div>
    </>
  );
}
