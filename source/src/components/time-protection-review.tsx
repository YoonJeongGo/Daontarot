import { useState } from "react";
import { useCommunityLoad } from "@/lib/use-community-load";
import {
  decideTimeCase,
  issues,
  remedies,
  responses,
  statuses,
  timeError,
  timeLabel,
  timeQueue,
  type TimeReview,
  type Verdict,
} from "@/lib/time-protection";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";

const verdicts = {
  assisted: "도움 처리 완료",
  close: "환불 없이 검토 종료",
  approve: "전액 환불 승인 · 송금 대기로",
};
const evidence = (joined: boolean, stamp: string | null) =>
  stamp ? timeLabel(stamp) : joined ? "입장 기록만 있음" : "미입장";
const won = (price: number) => price.toLocaleString("ko-KR") + "원";

function Decide({
  actor,
  item,
  done,
}: {
  actor: string;
  item: TimeReview;
  done: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Verdict | "">("");
  const [ack, setAck] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = !!action && ack && note.trim().length >= 5 && !busy;
  const approve = action === "approve";
  async function confirm() {
    if (!valid || !action) return;
    setBusy(true);
    setError("");
    try {
      await decideTimeCase(actor, item, action, note, ack);
      setOpen(false);
      done(
        approve
          ? "전액 환불을 승인했어요. 송금 대기에서 직접 이체 후 완료를 기록하세요."
          : "시간 보호 처리 결과를 기록했어요.",
      );
    } catch (err) {
      setError(timeError(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (busy) return;
        setOpen(v);
        setAction("");
        setAck(false);
        setNote("");
        setError("");
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outlineGold">처리 내용 확인</Button>
      </DialogTrigger>
      <DialogContent className="rounded-2xl p-5">
        <DialogHeader>
          <DialogTitle>상담 시간 보호 검토</DialogTitle>
          <DialogDescription>
            {item.counselor} · {timeLabel(item.opensAt)} (한국 시간) · {won(item.amount)}
            <br />
            예약 {item.bookingId}
          </DialogDescription>
        </DialogHeader>
        <p>
          {issues[item.issue]} · {remedies[item.remedy]} 요청
        </p>
        <label>
          처리 선택
          <select
            value={action}
            className="mt-1 min-h-11 w-full rounded-lg border bg-background px-2"
            disabled={busy}
            onChange={(e) => {
              setAction(e.target.value as Verdict);
              setAck(false);
              setError("");
            }}
          >
            <option value="">처리 방법 선택</option>
            <option value="assisted">{verdicts.assisted}</option>
            <option value="close">{verdicts.close}</option>
            {!item.automaticMiss && item.remedy === "refund" && (
              <option value="approve">{verdicts.approve}</option>
            )}
          </select>
        </label>
        {item.automaticMiss && (
          <p>실시간 미입장 건은 아래 미응답·환불 목록에서 환불 여부를 먼저 검토해 주세요.</p>
        )}
        <label>
          내부 처리 사유 (5~300자)
          <Textarea
            value={note}
            maxLength={300}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
            placeholder="개인정보·계좌번호·상담 내용은 적지 마세요."
          />
        </label>
        {action && (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-5 shrink-0"
              checked={ack}
              disabled={busy}
              onChange={(e) => setAck(e.target.checked)}
            />
            {approve
              ? "실제 수취 내역과 미제공 사유를 대조했어요. 상담을 종료하고 " +
                won(item.amount) +
                " 전액을 송금 대기로 기록합니다. 자동 이체되지 않아요."
              : action === "assisted"
                ? "당사자에게 도움이나 대체 시간 조율 결과를 안내했어요. 예약과 결제 상태는 그대로 유지됩니다."
                : "당사자의 상황을 확인했어요. 이 요청을 환불 없이 종결하며 예약과 결제 상태는 바뀌지 않아요."}
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="grid gap-2">
          <Button
            variant={approve ? "destructive" : "gold"}
            className={approve ? "bg-red-800 text-white hover:bg-red-900" : undefined}
            disabled={!valid}
            onClick={confirm}
          >
            {busy ? "처리 중…" : action ? verdicts[action] : "처리 확정"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            돌아가기
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Queue({ actor }: { actor: string }) {
  const [history, setHistory] = useState(false);
  const [offset, setOffset] = useState(0);
  const [message, setMessage] = useState("");
  const result = useCommunityLoad(
    [actor, history, offset].join(":"),
    true,
    () => timeQueue(actor, history, offset),
    false,
    false,
    timeError,
  );
  function refresh() {
    setMessage("");
    result.reload();
  }
  return (
    <div className="space-y-3 p-3 text-sm leading-relaxed">
      <p>
        예약·실시간 상담 중 손님이 접수한 요청이에요. 한국 시간 기준이며, 입장과 채팅 기록만으로
        실제 통화나 상담 여부를 단정할 수 없어요.
      </p>
      <div className="flex flex-wrap gap-2">
        {[false, true].map((past) => (
          <Button
            key={String(past)}
            size="sm"
            variant={history === past ? "gold" : "outline"}
            aria-pressed={history === past}
            onClick={() => {
              setOffset(0);
              setMessage("");
              setHistory(past);
            }}
          >
            {past ? "처리 내역" : "검토 대기"}
          </Button>
        ))}
        <Button size="sm" variant="ghost" disabled={result.loading} onClick={refresh}>
          목록 새로고침
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {result.loading && <p role="status">시간 보호 요청 확인 중…</p>}
      {result.error && <p role="alert">{result.error}</p>}
      {result.data?.items.length === 0 && <p>표시할 시간 보호 요청이 없어요.</p>}
      {result.data?.items.map((item) => (
        <article
          key={item.id}
          className="space-y-2 rounded-lg border bg-background p-3 [overflow-wrap:anywhere]"
        >
          <h3 className="font-semibold">
            {item.counselor} · {item.instant ? "실시간" : "예약"} · {won(item.amount)}
          </h3>
          <p>
            접수 {item.id.slice(0, 8).toUpperCase()} · {timeLabel(item.openedAt)}
            <br />
            예약 {item.bookingId}
          </p>
          <p className="font-medium text-gold">
            {remedies[item.remedy]} · {statuses[item.status]}
          </p>
          <p>
            손님 · {issues[item.issue]}
            <br />
            선생님 · {item.response ? responses[item.response] : "상황 전달 전"}
          </p>
          {item.originalRemedy && item.escalatedAt && (
            <p>
              {remedies[item.originalRemedy]} 요청에서 환불 검토로 변경 ·{" "}
              {timeLabel(item.escalatedAt)}
            </p>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted-foreground">
            <dt>입장 가능</dt>
            <dd>{timeLabel(item.opensAt)}</dd>
            <dt>{item.finishedAt ? "실제 종료" : "종료 시각"}</dt>
            <dd>{timeLabel(item.finishedAt ?? item.endsAt)}</dd>
            <dt>손님 입장</dt>
            <dd>{evidence(item.guestJoined, item.guestJoinedAt)}</dd>
            <dt>선생님 입장</dt>
            <dd>{evidence(item.teacherJoined, item.teacherJoinedAt)}</dd>
            <dt>손님 첫 채팅</dt>
            <dd>{item.guestFirstAt ? timeLabel(item.guestFirstAt) : "기록 없음"}</dd>
            <dt>선생님 첫 채팅</dt>
            <dd>{item.teacherFirstAt ? timeLabel(item.teacherFirstAt) : "기록 없음"}</dd>
          </dl>
          {item.automaticMiss && (
            <p>
              실시간 미입장 건이기도 해요. 전액 환불 승인은 아래 미응답·환불 목록에서 처리하세요.
            </p>
          )}
          {item.reviewedAt && (
            <p>
              처리 {timeLabel(item.reviewedAt)} · {item.note}
              <br />
              담당자 {item.reviewer}
            </p>
          )}
          {item.status === "open" && (
            <Decide
              actor={actor}
              item={item}
              done={(msg) => {
                setMessage(msg);
                setOffset(0);
                result.reload();
              }}
            />
          )}
        </article>
      ))}
      {(offset > 0 || result.data?.hasMore) && (
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={offset === 0 || result.loading}
            onClick={() => setOffset(offset - 20)}
          >
            이전 20건
          </Button>
          <Button
            variant="outline"
            disabled={!result.data?.hasMore || result.loading}
            onClick={() => setOffset(offset + 20)}
          >
            다음 20건
          </Button>
        </div>
      )}
    </div>
  );
}

export function TimeProtectionReview({ actorId }: { actorId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="시간 보호 요청 관리" className="rounded-xl border border-gold/25 bg-card">
      <Button
        variant="ghost"
        aria-expanded={open}
        className="h-auto min-h-11 w-full flex-wrap justify-between gap-2 px-3"
        onClick={() => setOpen(!open)}
      >
        <span>예약·실시간 시간 보호 요청</span>
        <span className="text-xs text-gold">{open ? "접기" : "검토하기"}</span>
      </Button>
      {open && <Queue key={actorId} actor={actorId} />}
    </section>
  );
}
