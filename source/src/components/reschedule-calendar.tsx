import { Clock, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import type { RescheduleCalendarState } from "@/hooks/use-reschedule-calendar";
import { RescheduleConnectionNotice } from "@/components/reschedule-connection";
import { parseYmd, WEEKDAY_LABELS } from "@/lib/format-booking-date";

export function RescheduleCalendar({
  calendar,
  faqHref,
}: {
  calendar: RescheduleCalendarState;
  faqHref: string;
}) {
  const { week, selectedDate, selectedTime, times } = calendar;
  const { days } = week;
  const {
    slots,
    visibleTimes,
    hideUnavailableSlots,
    setHideUnavailableSlots,
    timeManuallySelected,
    resettingManual,
  } = times;
  const { availability, loadingSlots } = slots;
  return (
    <>
      {/* 날짜 선택 */}
      <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
        {week.error && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            {week.error}{" "}
            <button type="button" onClick={week.retry} className="underline">
              다시 확인
            </button>
          </p>
        )}
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-lg font-semibold">새 날짜 선택</h2>
          <div className="flex items-center gap-2">
            <button
              onClick={week.previous}
              className="p-2 rounded-lg hover:bg-accent/50 disabled:opacity-30"
              disabled={week.first}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-sm font-medium text-gold w-10 text-center">
              {days[0].date.getMonth() + 1}월
            </span>
            <button onClick={week.next} className="p-2 rounded-lg hover:bg-accent/50">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {days.map(({ date, key, past, noAvailability, disabled }) => {
            const isSelected = selectedDate === key;
            return (
              <button
                key={key}
                onClick={() => {
                  if (disabled) return;
                  week.choose(key);
                }}
                disabled={disabled}
                title={
                  past
                    ? "지난 날짜는 선택할 수 없습니다"
                    : noAvailability
                      ? "이 날짜는 상담 가능한 시간이 없습니다"
                      : undefined
                }
                className={`relative flex flex-col items-center justify-center py-3 rounded-lg border transition-all ${
                  disabled
                    ? "border-border bg-muted/20 text-muted-foreground/60 cursor-not-allowed"
                    : isSelected
                      ? "border-gold bg-gold/15 text-gold"
                      : "border-border bg-secondary/30 hover:border-gold/40"
                }`}
              >
                <span className="text-xs text-muted-foreground">
                  {WEEKDAY_LABELS[date.getDay()]}
                </span>
                <span className="font-display text-lg font-semibold">{date.getDate()}</span>
                {noAvailability && (
                  <span className="mt-0.5 text-[9px] text-muted-foreground/70">휴무</span>
                )}
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm border border-gold bg-gold/30" />
            선택됨
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm border border-border bg-secondary/30" />
            예약 가능
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm border border-border bg-muted/30" />
            휴무·지난 날짜
          </span>
        </p>
      </section>

      {selectedDate && !parseYmd(selectedDate) && (
        <p
          role="alert"
          data-testid="booking-date-invalid"
          className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          유효하지 않은 예약 날짜입니다. 달력에서 날짜를 다시 선택해 주세요.
        </p>
      )}

      {/* 시간 선택 */}
      {selectedDate && (
        <section className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 mb-6">
          <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
            <p className="text-sm text-gold flex items-center gap-2">
              <Clock className="h-4 w-4" />
              상담 가능 시간
            </p>
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideUnavailableSlots}
                onChange={(e) => setHideUnavailableSlots(e.target.checked)}
                className="h-3 w-3 accent-gold"
              />
              예약 가능 시간만 보기
            </label>
          </div>
          {loadingSlots ? (
            <div className="flex flex-col items-center justify-center gap-2 py-6">
              <Loader2 className="h-5 w-5 animate-spin text-gold" />
              <p className="text-xs text-muted-foreground">가용 시간을 불러오는 중입니다…</p>
            </div>
          ) : !times.hasHours ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              {availability.length === 0
                ? "해당 타로 선생님은 아직 가용시간이 등록되지 않았어요."
                : "선택한 날짜는 휴무일입니다. 다른 날짜를 선택해주세요."}
            </p>
          ) : (
            <>
              <RescheduleConnectionNotice slots={slots} faqHref={faqHref} />
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {visibleTimes.length === 0 ? (
                  <p className="col-span-full text-sm text-muted-foreground py-4 text-center">
                    이 날짜에 예약 가능한 시간이 없습니다. 다른 날짜를 선택해 주세요.
                  </p>
                ) : (
                  visibleTimes.map(({ time: t, isOwn, isBooked, past, isDisabled }) => {
                    const isSelected = selectedTime === t;
                    const isManual = isSelected && timeManuallySelected;
                    return (
                      <button
                        key={t}
                        onClick={() => {
                          if (isDisabled) return;
                          times.choose(t);
                        }}
                        disabled={isDisabled}
                        aria-pressed={isSelected}
                        data-manual={isManual ? "true" : undefined}
                        className={`relative py-2.5 rounded-lg border text-sm transition-all ${
                          isDisabled
                            ? "border-border bg-muted/30 text-muted-foreground line-through cursor-not-allowed"
                            : isManual
                              ? "border-gold bg-gold/25 text-gold font-semibold ring-2 ring-gold/60 ring-offset-1 ring-offset-background shadow-glow"
                              : isSelected
                                ? "border-gold bg-gold/15 text-gold font-medium"
                                : "border-border bg-secondary/30 hover:border-gold/40"
                        }`}
                        title={
                          past
                            ? "지난 시간은 선택할 수 없습니다"
                            : isBooked
                              ? "이미 예약된 시간입니다"
                              : isOwn
                                ? "현재 예약된 시간"
                                : isManual
                                  ? "직접 선택한 시간"
                                  : undefined
                        }
                      >
                        {t}
                        {isManual && (
                          <span
                            aria-label="수동 선택"
                            className="absolute -top-1.5 -right-1.5 px-1.5 py-0.5 rounded-full bg-gold text-gold-foreground text-[9px] leading-none font-semibold shadow"
                          >
                            수동 선택
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
              <p className="mt-3 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm border border-gold bg-gold/30" />
                  선택됨
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm border border-gold bg-gold/60 ring-1 ring-gold/60" />
                  수동 선택
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-sm border border-border bg-secondary/30" />
                  예약 가능
                </span>
                {!hideUnavailableSlots && (
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-sm border border-border bg-muted/30" />
                    지난 시간·예약 마감
                  </span>
                )}
              </p>
              {/* 슬롯 그리드 하단 고정 영역 — 수동 선택 여부와 무관하게
                      항상 동일한 위치/높이를 유지하여 UI 점프를 방지한다. */}
              <div className="mt-2 flex items-center justify-end min-h-[28px]">
                {timeManuallySelected && !resettingManual && (
                  <span className="text-[11px] text-muted-foreground mr-2">
                    자동 선택으로 되돌립니다
                  </span>
                )}
                {resettingManual && (
                  <span className="text-[11px] text-muted-foreground mr-2">초기화 중…</span>
                )}
                <button
                  type="button"
                  onClick={times.reset}
                  disabled={!timeManuallySelected || resettingManual}
                  aria-disabled={!timeManuallySelected || resettingManual}
                  aria-busy={resettingManual}
                  aria-label="수동 선택 초기화"
                  className={`inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-md border transition-all duration-200 ${
                    timeManuallySelected && !resettingManual
                      ? "border-gold/40 text-gold hover:bg-gold/10 opacity-100 cursor-pointer"
                      : "border-border/40 text-muted-foreground/50 opacity-50 cursor-not-allowed"
                  }`}
                >
                  {resettingManual && (
                    <svg
                      className="animate-spin h-3 w-3"
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                      />
                    </svg>
                  )}
                  {resettingManual ? "처리 중…" : "수동 선택 초기화"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
