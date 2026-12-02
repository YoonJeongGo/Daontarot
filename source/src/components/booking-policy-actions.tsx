import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  bookingPolicyStatusFn,
  requestBookingAdjustmentFn,
  reviewBookingAdjustmentFn,
  overrideCancelBookingFn,
  type BookingPolicyStatus,
} from "@/lib/booking-policy.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function BookingPolicyActions({
  bookingId,
  admin = false,
}: {
  bookingId?: string;
  admin?: boolean;
}) {
  const status = useServerFn(bookingPolicyStatusFn),
    request = useServerFn(requestBookingAdjustmentFn),
    review = useServerFn(reviewBookingAdjustmentFn),
    override = useServerFn(overrideCancelBookingFn);
  const [data, setData] = useState<BookingPolicyStatus | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const [duration, setDuration] = useState(30),
    [party, setParty] = useState(1),
    [reason, setReason] = useState("");
  const [target, setTarget] = useState(""),
    [amount, setAmount] = useState(""),
    [code, setCode] = useState(""),
    [ack, setAck] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    let active = true;
    setData(null);
    void status({ data: { bookingId } })
      .then((r) => {
        if (active) setData(r);
      })
      .catch(() => {
        if (active) setError("검토 요청을 불러오지 못했습니다.");
      });
    return () => {
      active = false;
    };
  }, [status, bookingId, revision]);
  const perform = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      setNotice(message);
      setRequestId(crypto.randomUUID());
      setRevision((v) => v + 1);
    } catch {
      setError(
        "처리되지 않았습니다. 권한·입력·기존 요청 상태를 확인한 뒤 같은 내용으로 다시 시도해주세요.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label={admin ? "예약 예외와 차액 검토" : "차액 검토 요청"}
      className="rounded-xl border border-gold/20 p-5 space-y-3"
    >
      <h2 className="font-display text-lg">
        {admin ? "예약 예외·차액 검토" : "예약 변경 차액 검토"}
      </h2>
      <p className="text-sm text-muted-foreground">
        추가 입금·부분 환불은 검토 요청으로 기록합니다. 기존 입금·예약 금액은 보존하며, 이 화면은
        돈을 송금하거나 일정을 변경하지 않습니다.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          setError("");
          setRevision((v) => v + 1);
        }}
      >
        요청 다시 조회
      </Button>
      {!admin && bookingId && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <div>
              <Label htmlFor="adjust-duration">변경 희망 상담 시간</Label>
              <select
                id="adjust-duration"
                className="block border rounded p-2 bg-background"
                value={duration}
                onChange={(e) => {
                  setDuration(Number(e.target.value));
                  setRequestId(crypto.randomUUID());
                }}
              >
                {[30, 60, 90, 120, 150, 180, 210, 240].map((v) => (
                  <option key={v} value={v}>
                    {v}분
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="adjust-party">인원</Label>
              <Input
                id="adjust-party"
                type="number"
                min="1"
                max="6"
                value={party}
                onChange={(e) => {
                  setParty(Number(e.target.value));
                  setRequestId(crypto.randomUUID());
                }}
              />
            </div>
          </div>
          <Label htmlFor="adjust-reason">검토 요청 사유</Label>
          <Textarea
            id="adjust-reason"
            value={reason}
            maxLength={500}
            onChange={(e) => {
              setReason(e.target.value);
              setRequestId(crypto.randomUUID());
            }}
          />
          <Button
            disabled={busy || reason.trim().length < 2}
            onClick={() =>
              void perform(
                () =>
                  request({
                    data: { bookingId, requestId, durationMin: duration, partySize: party, reason },
                  }),
                "검토 요청을 기록했습니다. 실제 추가 결제·환불은 실행하지 않았습니다.",
              )
            }
          >
            서버 견적으로 차액 검토 요청
          </Button>
        </div>
      )}
      {data?.requests.map((r) => (
        <article key={r.id} className="rounded border p-3 space-y-2">
          <p>
            {r.target_duration_min}분 · {r.target_party_size}명 · {r.state}
          </p>
          <p>
            기존 {r.old_amount.toLocaleString()}원 → 새 견적 {r.quoted_amount.toLocaleString()}원 ·
            차액 {(r.quoted_amount - r.old_amount).toLocaleString()}원
          </p>
          <p className="text-sm">{r.reason}</p>
          {r.review_note && <p className="text-sm">검토 기록: {r.review_note}</p>}
          {admin && r.state === "requested" && (
            <AdjustmentReview
              id={r.id}
              busy={busy}
              submit={(state, note) =>
                void perform(
                  () => review({ data: { requestId: r.id, state, note } }),
                  "검토 결과를 기록했습니다. 실제 결제·환불과 별도입니다.",
                )
              }
            />
          )}
        </article>
      ))}
      {data && data.requests.length === 0 && <p>검토 요청이 없습니다.</p>}
      {admin && (
        <div className="border-t pt-4 space-y-3">
          <h3>기한 예외 취소</h3>
          {!data?.canOverride ? (
            <p>비활성: 소유자의 허용 사유·환불 기준 결정과 별도 실행 권한이 필요합니다.</p>
          ) : (
            <>
              <p>
                예약을 취소하고 환불 검토로 분리합니다. 기존 입금 사실은 보존하며 실제 환불 송금은
                실행하지 않습니다.
              </p>
              <Label htmlFor="override-booking">취소할 예약 ID</Label>
              <Input
                id="override-booking"
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value);
                  setRequestId(crypto.randomUUID());
                }}
              />
              <Label htmlFor="override-amount">확인한 현재 예약 금액</Label>
              <Input
                id="override-amount"
                type="number"
                min="0"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setRequestId(crypto.randomUUID());
                }}
              />
              <Label htmlFor="override-code">승인된 예외 사유</Label>
              <select
                id="override-code"
                className="block border p-2 bg-background"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setRequestId(crypto.randomUUID());
                }}
              >
                <option value="">사유 선택</option>
                {data.overrideReasons.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <Label htmlFor="override-reason">구체적 사유 (10자 이상)</Label>
              <Textarea
                id="override-reason"
                value={reason}
                maxLength={500}
                onChange={(e) => {
                  setReason(e.target.value);
                  setRequestId(crypto.randomUUID());
                }}
              />
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                예약·금액 영향을 확인했고, 기존 취소 기한을 우회하는 예외 취소임을 확인했습니다.
              </label>
              <Button
                variant="destructive"
                disabled={busy || !ack || !target || !amount || !code || reason.trim().length < 10}
                onClick={() =>
                  void perform(
                    () =>
                      override({
                        data: {
                          bookingId: target,
                          requestId,
                          expectedAmount: Number(amount),
                          reasonCode: code,
                          reason,
                          acknowledgeDeadline: true,
                        },
                      }),
                    "예외 취소를 기록했습니다. 환불은 별도 검토가 필요합니다.",
                  )
                }
              >
                기한 예외 취소 실행
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
function AdjustmentReview({
  id,
  busy,
  submit,
}: {
  id: string;
  busy: boolean;
  submit: (state: "reviewed" | "declined", note: string) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <div className="space-y-2">
      <Label htmlFor={`review-${id}`}>검토 사유</Label>
      <Textarea
        id={`review-${id}`}
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="flex gap-2">
        <Button disabled={busy || note.trim().length < 2} onClick={() => submit("reviewed", note)}>
          검토 완료 기록
        </Button>
        <Button
          variant="outline"
          disabled={busy || note.trim().length < 2}
          onClick={() => submit("declined", note)}
        >
          반려 기록
        </Button>
      </div>
    </div>
  );
}
