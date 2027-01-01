import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { applyDateAvailability, kstCalendarDay } from "@/lib/booking-slots";

import { Clock, Search } from "lucide-react";
import type { AvailabilityRow } from "@/components/teacher-weekly-availability";
import type { DatedScheduleRule } from "@/lib/use-date-schedule-rules";
import type { SchedulePreviewSlot } from "@/lib/schedule-preview";
import { WEEKDAY_LABELS } from "@/lib/format-booking-date";
import { useCalendarBookings } from "@/hooks/use-calendar-bookings";
import {
  bookingsOnDate,
  formatYMD,
  matchesSlot,
  STATUS_LABEL,
  type BookingInfo,
} from "@/lib/teacher-calendar";
import { loadDayPreview, loadMonthRules } from "@/lib/teacher-schedule-data";
import { TeacherScheduleExport } from "./teacher-schedule-export";

export function CalendarPreview({
  rows,
  tarotistId,
  initialDate,
}: {
  rows: AvailabilityRow[];
  tarotistId: string;
  initialDate?: string;
}) {
  const today = useMemo(() => {
    const d = kstCalendarDay();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const [selected, setSelected] = useState<Date | undefined>(() =>
    initialDate ? new Date(`${initialDate}T00:00:00`) : today,
  );
  const [month, setMonth] = useState(selected ?? today);
  const [scheduleRevision, setScheduleRevision] = useState(0);
  const [monthRules, setMonthRules] = useState<DatedScheduleRule[] | null>(null);
  const [preview, setPreview] = useState<{
    key: string;
    slots: SchedulePreviewSlot[];
    error: string;
  }>({ key: "", slots: [], error: "" });
  useEffect(() => {
    const refresh = () => setScheduleRevision((value) => value + 1);
    window.addEventListener("daon:schedule-changed", refresh);
    return () => {
      window.removeEventListener("daon:schedule-changed", refresh);
    };
  }, []);
  // 예약자 이름 검색
  const [depositorSearch, setDepositorSearch] = useState("");
  // 가용 슬롯만 표시
  const [availableOnly, setAvailableOnly] = useState(false);
  // 표시할 예약 상태 (raw key). null = 전체
  const [statusFilter, setStatusFilter] = useState<Set<string> | null>(null);
  // 시간대 필터 (HH:MM). 빈 문자열 = 미설정
  const [timeFrom, setTimeFrom] = useState<string>("");
  const [timeTo, setTimeTo] = useState<string>("");

  const { bookingMap, blockingList } = useCalendarBookings(tarotistId, formatYMD(today));
  const monthFrom = formatYMD(new Date(month.getFullYear(), month.getMonth(), 1));
  const monthTo = formatYMD(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  useEffect(() => {
    let current = true;
    setMonthRules(null);
    void loadMonthRules(tarotistId, monthFrom, monthTo).then(
      (rules) => {
        if (current) setMonthRules(rules);
      },
      () => {
        if (current) setMonthRules(null);
      },
    );
    return () => {
      current = false;
    };
  }, [tarotistId, monthFrom, monthTo, scheduleRevision, rows]);

  const selectedKey = selected ? formatYMD(selected) : "";
  useEffect(() => {
    let current = true;
    setPreview({ key: "", slots: [], error: "" });
    if (selectedKey)
      void loadDayPreview(tarotistId, selectedKey, bookingMap).then(
        (slots) => {
          if (current) setPreview({ key: selectedKey, slots, error: "" });
        },
        () => {
          if (current)
            setPreview({
              key: selectedKey,
              slots: [],
              error: "예약 가능 시간을 확인하지 못했습니다. 새로고침 후 다시 시도해주세요.",
            });
        },
      );
    return () => {
      current = false;
    };
  }, [tarotistId, selectedKey, rows, bookingMap, scheduleRevision]);
  const slotsForSelected = preview.key === selectedKey ? preview.slots : [];

  const filters = { depositorSearch, statusFilter, availableOnly, timeFrom, timeTo };
  const bookingsForSelected = bookingsOnDate(bookingMap, selectedKey, filters);
  const formatDate = (d: Date) =>
    `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAY_LABELS[d.getDay()]})`;

  // 캘린더 미리보기 영역으로 스크롤하기 위한 ref
  const calendarRef = useRef<HTMLDivElement | null>(null);

  const showDate = (date: Date | undefined) => {
    if (date) setSelected(date);
    // 다음 프레임에 스크롤 (모달 닫힘 애니메이션과 충돌 회피)
    setTimeout(() => {
      calendarRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };
  return (
    <section
      id="teacher-preview"
      tabIndex={-1}
      className="scroll-mt-24 rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 sm:p-5 mb-6"
    >
      <h2 className="font-display text-lg font-semibold mb-1 flex items-center gap-2">
        <Clock className="h-4 w-4 text-gold" />
        가용시간 & 예약 현황
      </h2>
      <p className="text-xs text-muted-foreground mb-4">
        등록한 주간 가용시간과 실제 예약 현황을 한 화면에서 확인하세요. 날짜를 선택하면 해당 일의
        슬롯과 예약 목록이 표시됩니다.
      </p>

      <TeacherScheduleExport
        tarotistId={tarotistId}
        selected={selected}
        today={today}
        bookingMap={bookingMap}
        filters={filters}
        onShowDate={showDate}
      />
      {/* 표시 필터: 화면과 내보내기에 모두 적용 */}
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
        <span className="text-xs text-muted-foreground mr-1">표시 필터:</span>
        <button
          type="button"
          aria-pressed={availableOnly}
          onClick={() => setAvailableOnly((v) => !v)}
          className={cn(
            "min-h-11 text-sm px-2 py-1 rounded-md border font-medium transition-all",
            availableOnly
              ? "border-gold bg-gold/20 text-gold"
              : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40",
          )}
        >
          {availableOnly ? "✓ " : ""}가용만
        </button>
        <span className="text-[11px] text-muted-foreground mx-1">상태:</span>
        {blockingList.map((s) => {
          const active = !availableOnly && (statusFilter === null || statusFilter.has(s));
          return (
            <button
              key={s}
              type="button"
              aria-pressed={active}
              disabled={availableOnly}
              onClick={() => {
                setStatusFilter((prev) => {
                  const base = prev ?? new Set(blockingList);
                  const next = new Set(base);
                  if (next.has(s)) next.delete(s);
                  else next.add(s);
                  return next;
                });
              }}
              className={cn(
                "min-h-11 text-sm px-2 py-1 rounded-md border font-medium transition-all",
                active
                  ? "border-mystic/40 bg-mystic/15 text-foreground"
                  : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40",
                availableOnly && "opacity-50 cursor-not-allowed",
              )}
            >
              {active ? "✓ " : ""}
              {STATUS_LABEL[s] ?? s}
            </button>
          );
        })}
        {(availableOnly || statusFilter !== null || depositorSearch || timeFrom || timeTo) && (
          <button
            type="button"
            onClick={() => {
              setAvailableOnly(false);
              setStatusFilter(null);
              setDepositorSearch("");
              setTimeFrom("");
              setTimeTo("");
            }}
            className="text-[11px] text-gold hover:underline ml-auto"
          >
            초기화
          </button>
        )}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
        <span className="text-xs text-muted-foreground">시간대 필터:</span>
        <input
          type="time"
          value={timeFrom}
          onChange={(e) => setTimeFrom(e.target.value)}
          className="min-h-11 min-w-0 max-w-full rounded-md border border-gold/20 bg-background/60 px-2 text-base text-foreground focus:outline-none focus:ring-1 focus:ring-gold/40"
          aria-label="시간대 시작"
        />
        <span className="text-xs text-muted-foreground">~</span>
        <input
          type="time"
          value={timeTo}
          onChange={(e) => setTimeTo(e.target.value)}
          className="min-h-11 min-w-0 max-w-full rounded-md border border-gold/20 bg-background/60 px-2 text-base text-foreground focus:outline-none focus:ring-1 focus:ring-gold/40"
          aria-label="시간대 끝"
        />
        {(timeFrom || timeTo) && (
          <button
            type="button"
            onClick={() => {
              setTimeFrom("");
              setTimeTo("");
            }}
            className="text-[11px] text-gold hover:underline"
          >
            시간대 초기화
          </button>
        )}
        <span className="text-[11px] text-muted-foreground ml-auto">
          예약자·상태·시간대 필터는 화면 표시와 CSV/PDF·기간 내보내기에 함께 적용됩니다.
        </span>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-gold/15 bg-background/40 p-3">
        <span className="text-xs text-muted-foreground">
          예약 가능 시간 계산에 포함하는 취소 외 상태:
        </span>
        {blockingList.length === 0 ? (
          <span className="text-xs text-muted-foreground">
            선택된 표시 상태 없음 (실제 예약 가능 여부와는 별개)
          </span>
        ) : (
          blockingList.map((s) => (
            <span
              key={s}
              className="text-[11px] px-2 py-0.5 rounded-md border border-gold/30 bg-gold/10 text-gold font-medium"
            >
              {STATUS_LABEL[s] ?? s}
            </span>
          ))
        )}
      </div>
      <div className="grid md:grid-cols-2 gap-5">
        <div ref={calendarRef} className="flex justify-center md:justify-start scroll-mt-20">
          <Calendar
            mode="single"
            selected={selected}
            month={month}
            onMonthChange={setMonth}
            onSelect={setSelected}
            disabled={(date) => date < today}
            modifiers={{
              hasSlots: (date) =>
                date >= today &&
                monthRules !== null &&
                applyDateAvailability(
                  rows,
                  monthRules.filter((rule) => rule.schedule_date === formatYMD(date)),
                  date.getDay(),
                ).length > 0,
            }}
            modifiersClassNames={{
              hasSlots:
                "relative after:content-[''] after:absolute after:bottom-1 after:left-1/2 after:-translate-x-1/2 after:h-1 after:w-1 after:rounded-full after:bg-gold",
            }}
            className={cn(
              "p-3 pointer-events-auto rounded-lg border border-gold/20 bg-background/40",
            )}
          />
        </div>
        <div>
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <p className="text-sm font-medium">
              {selected ? formatDate(selected) : "날짜를 선택하세요"}
            </p>
            {selected && (
              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <input
                  type="text"
                  value={depositorSearch}
                  onChange={(e) => setDepositorSearch(e.target.value)}
                  aria-label="예약자 이름 검색"
                  placeholder="예약자 이름 검색"
                  className="min-h-11 w-44 max-w-full rounded-md border border-gold/20 bg-background/60 pl-7 pr-2 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-gold/40"
                />
              </div>
            )}
          </div>
          {!selected ? (
            <p className="text-xs text-muted-foreground">달력에서 날짜를 골라주세요.</p>
          ) : preview.key !== selectedKey ? (
            <p role="status" className="text-sm">
              예약 가능 시간을 확인하고 있습니다.
            </p>
          ) : preview.error ? (
            <p role="alert" className="text-sm text-destructive">
              {preview.error}{" "}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setScheduleRevision((v) => v + 1)}
              >
                예약 현황 다시 불러오기
              </Button>
            </p>
          ) : slotsForSelected.length === 0 ? (
            <>
              <p className="text-xs text-muted-foreground py-6 text-center rounded-lg border border-dashed border-border bg-muted/10">
                이 날짜에는 예약 가능한 운영시간이 없습니다. 휴무·날짜별 예외를 확인해주세요.
              </p>
              {bookingsForSelected.length > 0 && <BookingList items={bookingsForSelected} />}
            </>
          ) : (
            (() => {
              const filteredSlots = slotsForSelected.filter((s) =>
                matchesSlot(s.time, s.available, s.booking, filters),
              );
              const available = filteredSlots.filter((s) => s.available);
              const bookedCount = filteredSlots.filter((s) => s.booking).length;
              const pastCount = filteredSlots.filter((s) => s.past && !s.booking).length;
              return (
                <>
                  <div className="flex flex-wrap gap-2">
                    {filteredSlots.map((s, i) => {
                      if (!s.booking) {
                        return (
                          <span
                            key={`${s.time}-${i}`}
                            className="text-xs px-2.5 py-1 rounded-md border border-gold/30 bg-gold/10 text-gold font-medium"
                            title={s.available ? "예약 가능" : "지난 시간"}
                          >
                            {s.time} · {s.duration}분{s.past ? " · 지난 시간" : ""}
                          </span>
                        );
                      }
                      const isConfirmed = s.booking.status === "confirmed";
                      return (
                        <span
                          key={`${s.time}-${i}`}
                          className={cn(
                            "text-xs px-2.5 py-1 rounded-md border font-medium",
                            isConfirmed
                              ? "border-mystic/40 bg-mystic/15 text-foreground"
                              : "border-border bg-muted/30 text-muted-foreground",
                          )}
                          title={`${STATUS_LABEL[s.booking.status] ?? s.booking.status}${
                            s.booking.depositor_name ? ` · ${s.booking.depositor_name}` : ""
                          }`}
                        >
                          {s.time} ·{" "}
                          {STATUS_LABEL[s.booking.status] ??
                            (s.booking.status === "occupied" ? "점유" : s.booking.status)}
                        </span>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-2">
                    {depositorSearch.trim() ? (
                      <>
                        검색 결과: 가용 시작 시간 {available.length}개 · 점유 {bookedCount}개 · 지난
                        시간 {pastCount}개
                      </>
                    ) : (
                      <>
                        가용 시작 시간 {available.length}개 · 점유 {bookedCount}개 · 지난 시간{" "}
                        {pastCount}개
                      </>
                    )}
                  </p>
                  {bookingsForSelected.length > 0 && <BookingList items={bookingsForSelected} />}
                </>
              );
            })()
          )}
          <p className="text-[11px] text-muted-foreground mt-3">
            * 달력 점은 휴무·예외를 반영한 운영시간 등록 표시입니다. 선택일의 30분 상담 가능 시간은
            고객 예약과 같은 DB 규칙으로 확인합니다. 점유 시작 시간 개수는 예약 건수와 다릅니다.
          </p>
        </div>
      </div>
    </section>
  );
}

function BookingList({ items }: { items: Array<{ time: string } & BookingInfo> }) {
  return (
    <div className="mt-4 rounded-lg border border-gold/15 bg-background/40 p-3">
      <p className="text-xs font-medium text-muted-foreground mb-2">
        이 날짜의 예약 ({items.length}건)
      </p>
      <ul className="space-y-1.5">
        {items.map((b, i) => {
          const isConfirmed = b.status === "confirmed";
          return (
            <li key={`${b.time}-${i}`} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-medium text-foreground w-12">{b.time}</span>
              <span className="text-muted-foreground">{b.duration_min}분</span>
              <span className="text-muted-foreground">
                {b.party_size == null ? "인원 확인 중" : `${b.party_size}명`}
              </span>
              <span className="text-muted-foreground">
                {b.price == null ? "금액 확인 중" : `${b.price.toLocaleString()}원`}
              </span>
              <span
                className={cn(
                  "px-1.5 py-0.5 rounded text-[10px] font-medium",
                  isConfirmed
                    ? "bg-mystic/15 text-foreground border border-mystic/30"
                    : "bg-muted/40 text-muted-foreground border border-border",
                )}
              >
                {STATUS_LABEL[b.status] ?? b.status}
              </span>
              <span className="text-muted-foreground truncate">{b.depositor_name ?? "—"}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
