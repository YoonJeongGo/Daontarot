import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "@/lib/booking-contracts";
import { BOOKING_PARTY_SIZES } from "@/lib/booking-price";
import { reserveReturn } from "@/lib/consult-navigation";
import { useSupportMutation } from "@/lib/support-client";
import { ChatTrialSlotPicker } from "./chat-trial-slot-picker";

type Props = {
  userId?: string;
  counselorId: string;
  counselorName: string;
  price: number;
  initialDate: string;
  initialTime?: string;
  initialParty?: number | "invalid";
  onRefreshOffer: () => void;
};
export function ChatTrialBooking({
  userId,
  counselorId,
  counselorName,
  price,
  initialDate,
  initialTime = "",
  initialParty = 1,
  onRefreshOffer,
}: Props) {
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState("");
  const [party, setParty] = useState(initialParty);
  const [revision, setRevision] = useState(0);
  const request = useSupportMutation(userId ?? "");
  const total = typeof party === "number" ? price * party : null;
  const submit = () => {
    if (!userId || !date || !time || total === null) return;
    const args = {
      _actor: userId,
      _counselor_id: counselorId,
      _date: date,
      _time: time,
      _party: party,
      _quote: total,
    };
    void request.run(
      "book-chat-trial",
      args,
      async (id) => {
        const { data, error } = await bookingClient(supabase).rpc("book_chat_trial", {
          ...args,
          _id: id,
        });
        if (error) throw new Error(error.message);
        if (data !== id)
          throw new Error("접수 응답을 확인하지 못했습니다. 같은 선택으로 다시 확인해 주세요.");
      },
      () => {
        setTime("");
        setRevision((value) => value + 1);
        window.dispatchEvent(new Event("daon:chat-trials-changed"));
      },
    );
  };
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-base">{counselorName} · 15분 채팅 체험 예약</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          시험 서비스로 체험 일정을 저장합니다. 실제 결제와 채팅 연결은 제공하지 않습니다.
        </p>
        <fieldset disabled={request.pending} className="space-y-4">
          <ChatTrialSlotPicker
            counselorId={counselorId}
            date={date}
            time={time}
            onDateChange={(value) => {
              setTime("");
              setDate(value);
            }}
            onTimeChange={setTime}
            revision={revision}
            initialTime={initialTime}
          />
          <label className="block">
            체험 인원{" "}
            <select
              className="rounded border bg-background p-2"
              value={party}
              onChange={(e) => setParty(Number(e.target.value))}
            >
              {party === "invalid" && (
                <option value="invalid" disabled>
                  인원 선택
                </option>
              )}
              {BOOKING_PARTY_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}명
                </option>
              ))}
            </select>
          </label>
          {total === null ? (
            <p role="status">체험 인원을 다시 선택해 주세요.</p>
          ) : (
            <p aria-live="polite">
              1인 {price.toLocaleString("ko-KR")}원 × {party}명 · 체험 견적{" "}
              <strong>{total.toLocaleString("ko-KR")}원</strong>
            </p>
          )}
          {userId ? (
            <Button
              type="button"
              onClick={submit}
              disabled={!time || !date || total === null || request.pending}
            >
              15분 체험 예약 접수
            </Button>
          ) : (
            <Button asChild>
              <Link
                to="/login"
                search={{
                  redirectTo: reserveReturn({
                    tarotistId: counselorId,
                    date,
                    time: time || undefined,
                    partySize: party,
                    service: "chat-trial",
                  }),
                }}
              >
                로그인하고 체험 예약하기
              </Link>
            </Button>
          )}
        </fieldset>
        {request.message && (
          <p role="status">체험 예약을 접수했습니다. 내 체험 예약에서 확인할 수 있어요.</p>
        )}
        {request.error && (
          <div className="space-y-2">
            <p role="alert">{request.error}</p>
            <Button variant="outline" type="button" onClick={onRefreshOffer}>
              현재 체험 조건 다시 확인
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
