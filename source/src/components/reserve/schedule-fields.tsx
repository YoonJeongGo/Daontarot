import type { ReactNode } from "react";
import { CalendarDays, Clock } from "lucide-react";
import { BookingRestrictionNotice } from "@/components/booking-restriction-notice";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { ReservationSchedule } from "@/hooks/use-reservation-schedule";
import { kstParts } from "@/lib/booking-slots";
import { bookingOfferLabel } from "@/lib/counselor-booking-option";

export function ScheduleFields({
  schedule,
  restrictedTarotist,
  serviceSelector,
  hideStandard = false,
}: {
  schedule: ReservationSchedule;
  restrictedTarotist: string | null;
  serviceSelector?: ReactNode;
  hideStandard?: boolean;
}) {
  const {
    tarotists,
    tarotistId,
    listStatus,
    date,
    selectedTarotist,
    weekly,
    dateSchedule,
    loadingSlots,
    slotError,
    slots,
    time,
  } = schedule;
  return (
    <>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">1. 선생님 선택</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {tarotists.map((t) => (
            <Button
              key={t.id}
              type="button"
              variant={tarotistId === t.id ? "default" : "outline"}
              aria-pressed={tarotistId === t.id}
              onClick={() => schedule.selectCounselor(t.id)}
              className="h-auto max-w-full whitespace-normal break-words text-left"
            >
              {t.name} · {bookingOfferLabel(t.price_30min, t.booking_offer)}
            </Button>
          ))}
          {listStatus === "loading" && (
            <p className="text-sm text-muted-foreground">선생님 정보를 불러오는 중이에요…</p>
          )}
          {listStatus === "error" && (
            <Button variant="outline" onClick={schedule.refreshOffers}>
              예약 옵션 다시 불러오기
            </Button>
          )}
          {listStatus === "ready" && tarotists.length === 0 && (
            <p>예약 가능한 상담사가 없습니다.</p>
          )}
        </CardContent>
      </Card>

      {serviceSelector}
      {!hideStandard && (
        <>
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarDays className="h-4 w-4" /> 2. 상담일
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Input
                type="date"
                min={kstParts().dateKey}
                value={date}
                onChange={(e) => schedule.selectDate(e.target.value)}
                className="max-w-xs"
                aria-label="상담일"
              />
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Clock className="h-4 w-4" /> 3. 시간
              </CardTitle>
            </CardHeader>
            <CardContent>
              {restrictedTarotist && restrictedTarotist === tarotistId && (
                <BookingRestrictionNotice />
              )}
              {!selectedTarotist || !date ? (
                <p role="status" className="text-sm text-muted-foreground">
                  선생님과 상담일을 선택하면 예약 시간을 확인할 수 있어요.
                </p>
              ) : weekly.error ? (
                <p role="alert" className="text-sm text-destructive">
                  주간 상담 일정을 불러오지 못했어요.{" "}
                  <button type="button" onClick={weekly.reload} className="underline">
                    주간 일정 다시 확인
                  </button>
                </p>
              ) : dateSchedule.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {dateSchedule.error}{" "}
                  <button type="button" onClick={dateSchedule.retry} className="underline">
                    다시 확인
                  </button>
                </p>
              ) : weekly.loading || dateSchedule.loading || loadingSlots ? (
                <p role="status" className="text-sm text-muted-foreground">
                  상담 가능한 시간을 확인하고 있어요.
                </p>
              ) : slotError ? (
                <p role="alert" className="text-sm text-destructive">
                  예약된 시간을 확인하지 못했습니다.{" "}
                  <button type="button" className="underline" onClick={schedule.retrySlots}>
                    다시 확인
                  </button>
                </p>
              ) : slots.length === 0 ? (
                <p className="text-sm text-muted-foreground">이 날은 상담 가능한 시간이 없어요.</p>
              ) : (
                <div className="flex flex-wrap gap-2" data-testid="reserve-slots">
                  {slots.map((s) => {
                    const taken = !schedule.isTimeAvailable(s);
                    return (
                      <Button
                        key={s}
                        type="button"
                        size="sm"
                        disabled={taken}
                        variant={time === s ? "default" : "outline"}
                        aria-pressed={time === s}
                        onClick={() => schedule.selectTime(s)}
                      >
                        {s}
                        {taken ? " (마감)" : ""}
                      </Button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}
