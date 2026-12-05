import { CHAT_TRIAL_MAX_UNIT_PRICE } from "@/lib/manage-chat-trial-offer";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2, Users, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BookingAttemptNotice } from "@/components/booking-attempt-notice";
import { supabase } from "@/integrations/supabase/client";
import { BOOKING_DURATION_MIN, estimateBookingPrice } from "@/lib/booking-price";
import { reserveReturn, type ReserveSearch } from "@/lib/consult-navigation";
import { useReservationSchedule } from "@/hooks/use-reservation-schedule";
import { useReservationSubmission } from "@/hooks/use-reservation-submission";
import { ChatTrialBooking } from "./chat-trial-booking";
import { ScheduleFields } from "./schedule-fields";

type ReservationFormProps = {
  selection: ReserveSearch;
  userId?: string;
  availabilityRevision: number;
  onBooked: () => Promise<void>;
};

export function ReservationForm({
  selection,
  userId,
  availabilityRevision,
  onBooked,
}: ReservationFormProps) {
  const schedule = useReservationSchedule(selection, availabilityRevision);
  const { selectedTarotist, offer, date, time } = schedule;
  const [partySize, setPartySize] = useState(
    typeof selection.partySize === "number"
      ? selection.partySize
      : selection.partySize === "invalid"
        ? 0
        : 1,
  );
  const [trialCounselor, setTrialCounselor] = useState<string | null>(
    selection.service === "chat-trial" ? (selection.tarotistId ?? null) : null,
  );
  const trialPrice = selectedTarotist?.chat_trial_price;
  const offersTrial =
    typeof trialPrice === "number" &&
    Number.isSafeInteger(trialPrice) &&
    trialPrice > 0 &&
    trialPrice <= CHAT_TRIAL_MAX_UNIT_PRICE;
  const requestedTrial =
    !!trialCounselor && (!schedule.tarotistId || schedule.tarotistId === trialCounselor);
  const trialSelected = offersTrial && trialCounselor === selectedTarotist?.id;
  const [contact, setContact] = useState("");
  const validParty = offer.partySizes.includes(partySize);
  const totalPrice = validParty
    ? estimateBookingPrice(selectedTarotist?.price_30min, partySize)
    : null;

  const loginReturn = reserveReturn({
    tarotistId: selectedTarotist?.id,
    date: date || undefined,
    time: time ?? undefined,
    partySize: validParty ? partySize : "invalid",
  });

  // 저장된 연락처가 있으면 예약 폼에 미리 채워준다.
  useEffect(() => {
    if (!userId) return;
    let current = true;
    void (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("phone")
        .eq("user_id", userId)
        .maybeSingle();
      if (current && data?.phone) setContact((prev) => prev || data.phone!);
    })();
    return () => {
      current = false;
    };
  }, [userId]);

  const { submitting, pendingAttempt, attemptNotice, restrictedTarotist, checkAttempt, submit } =
    useReservationSubmission({ userId, schedule, partySize, totalPrice, contact, onBooked });

  return (
    <>
      {attemptNotice && (
        <BookingAttemptNotice
          message={attemptNotice.message}
          busy={submitting}
          onCheck={() => void checkAttempt()}
          onRetry={attemptNotice.retry ? () => void checkAttempt(true) : undefined}
        />
      )}
      <fieldset disabled={submitting || !!pendingAttempt} className="min-w-0">
        <ScheduleFields
          schedule={schedule}
          restrictedTarotist={restrictedTarotist}
          hideStandard={requestedTrial}
          serviceSelector={
            offersTrial &&
            selectedTarotist && (
              <div role="group" aria-label="예약 유형" className="mt-4 flex gap-2">
                <Button
                  type="button"
                  variant={trialSelected ? "outline" : "default"}
                  aria-pressed={!trialSelected}
                  onClick={() => setTrialCounselor(null)}
                >
                  30분 상담 예약
                </Button>
                <Button
                  type="button"
                  variant={trialSelected ? "default" : "outline"}
                  aria-pressed={trialSelected}
                  onClick={() => setTrialCounselor(selectedTarotist.id)}
                >
                  15분 채팅 체험 예약
                </Button>
              </div>
            )
          }
        />
        {trialSelected && selectedTarotist ? (
          <ChatTrialBooking
            key={selectedTarotist.id}
            userId={userId}
            counselorId={selectedTarotist.id}
            counselorName={selectedTarotist.name}
            price={trialPrice}
            initialDate={date}
            initialTime={
              selection.service === "chat-trial" && selectedTarotist.id === selection.tarotistId
                ? selection.time
                : undefined
            }
            initialParty={
              selection.service === "chat-trial" && selectedTarotist.id === selection.tarotistId
                ? selection.partySize
                : undefined
            }
            onRefreshOffer={schedule.refreshOffers}
          />
        ) : requestedTrial ? (
          schedule.listStatus === "ready" && (
            <section className="mt-4 space-y-3 rounded-lg border p-4">
              <p role="status">선택한 상담사의 15분 체험 예약은 현재 접수하지 않습니다.</p>
              <Button type="button" variant="outline" onClick={schedule.refreshOffers}>
                체험 접수 여부 다시 확인
              </Button>
              {selectedTarotist && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    schedule.clearTime();
                    setTrialCounselor(null);
                  }}
                >
                  30분 상담 예약 보기
                </Button>
              )}
            </section>
          )
        ) : (
          <>
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4" /> 4. 인원
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-2">
                {!offer.partySizes.length && <p role="status">현재 예약을 접수하지 않습니다.</p>}
                {!validParty && offer.partySizes.length > 0 && (
                  <p role="status">상담 인원을 다시 선택해 주세요.</p>
                )}
                {offer.partySizes.map((n) => (
                  <Button
                    key={n}
                    type="button"
                    size="sm"
                    variant={partySize === n ? "default" : "outline"}
                    onClick={() => setPartySize(n)}
                    aria-pressed={partySize === n}
                  >
                    {n}명
                  </Button>
                ))}
              </CardContent>
            </Card>

            {userId && (
              <Card className="mt-4">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Phone className="h-4 w-4" /> 5. 예약자 연락처
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <Input
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    placeholder="010-1234-5678"
                    inputMode="tel"
                    className="max-w-xs"
                    aria-label="예약자 연락처"
                    data-testid="reserve-contact"
                  />
                  <p className="mt-2 text-xs text-muted-foreground">
                    상담 안내와 일정 변경 연락에 사용돼요.
                  </p>
                </CardContent>
              </Card>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
              <div>
                <p className="text-sm text-muted-foreground">
                  {selectedTarotist?.name ?? "-"} · {date} {time ?? "시간 미선택"} ·{" "}
                  {BOOKING_DURATION_MIN}분 · {validParty ? `${partySize}명` : "인원 확인 필요"}
                </p>
                <p className="text-xl font-semibold tabular-nums" data-testid="reserve-total">
                  {totalPrice === null ? "금액 확인 필요" : `${totalPrice.toLocaleString()}원`}
                </p>
                {!userId && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    연락처는 로그인 후 입력해 주세요.
                  </p>
                )}
              </div>
              {userId ? (
                <Button
                  onClick={() => void submit()}
                  disabled={submitting || !!pendingAttempt || !time || totalPrice === null}
                >
                  {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  예약 접수하기
                </Button>
              ) : (
                <Button asChild>
                  <Link to="/login" search={{ redirectTo: loginReturn }}>
                    로그인하고 예약하기
                  </Link>
                </Button>
              )}
            </div>
          </>
        )}
      </fieldset>
    </>
  );
}
