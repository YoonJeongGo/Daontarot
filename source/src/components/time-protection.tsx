import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { useCommunityLoad } from "@/lib/use-community-load";
import {
  issues,
  remedies,
  statuses,
  timeLabel,
  timeError,
  responses,
  myTimeCase,
  openTimeCase,
  escalateTimeCase,
  respondToTimeCase,
  type Response,
  type TimeCase,
} from "@/lib/time-protection";
import type { RoomSnapshot } from "@/lib/consult-room";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";

const field =
  "block mt-1 min-h-11 w-full rounded-lg border border-input bg-background px-2 text-base";
const explanation = {
  open: "양쪽의 입장과 첫 메시지 시각, 전달된 상황을 확인해요. 접수만으로 시간 변경이나 환불, 제재가 이뤄지지는 않아요.",
  pending: "승인된 환불금을 아직 송금하기 전이에요.",
  refunded: "운영자가 환불 처리를 완료했다고 기록했어요.",
  close: "환불 없이 검토가 끝났어요. 이의가 있으면 접수 번호와 함께 고객센터로 문의해 주세요.",
  assisted: "운영자가 도움 처리를 마쳤어요. 새 일정은 별도 안내와 내 예약에서 확인하세요.",
};

export function TimeProtection({
  actorId,
  room,
  offline,
}: {
  actorId: string;
  room: RoomSnapshot;
  offline: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState<TimeCase["issue"] | "">("");
  const [remedy, setRemedy] = useState<TimeCase["remedy"] | "">("");
  const [reply, setReply] = useState<Response | "">("");
  const [escalate, setEscalate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const teacher = room.role === "teacher";
  const closed = room.stage === "cancelled" || room.stage === "ended";
  const result = useCommunityLoad(
    actorId + ":" + room.bookingId,
    true,
    () => myTimeCase(actorId, room.bookingId),
    false,
    true,
    timeError,
  );
  const { reload } = result;
  // Reuse the room's visibility-aware clock. No separate timer while hidden.
  const slice = Math.floor(Date.parse(room.serverTime) / 30000);
  useEffect(() => {
    if ((open || teacher || room.stage === "cancelled") && !offline) reload();
  }, [slice, open, offline, reload, room.stage, teacher]);
  const item = result.data?.items[0];
  const cancel = room.stage === "cancelled";
  if (cancel && !item && !open) return null;
  async function submit() {
    if (busy || offline || result.loading) return;
    setError("");
    setBusy(true);
    try {
      if (teacher && reply && item) await respondToTimeCase(actorId, item, reply);
      else if (!teacher && item && escalate) await escalateTimeCase(actorId, item);
      else if (!teacher && !item && issue && remedy)
        await openTimeCase(actorId, room.bookingId, issue, remedy);
    } catch (err) {
      setError(timeError(err));
    } finally {
      setBusy(false);
      reload();
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setEscalate(false);
          setError("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outlineGold"
          className="min-h-11 shrink-0 gap-1 px-2 text-xs"
          title={item ? statuses[item.status] : "지연·무응답·끊김 도움"}
        >
          <ShieldCheck aria-hidden="true" className="size-4" />
          시간 보호{item?.status === "open" ? " · 접수" : ""}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md rounded-2xl p-5 text-sm leading-relaxed">
        <DialogHeader>
          <DialogTitle>상담 시간 보호</DialogTitle>
          <DialogDescription>
            예약·실시간 상담 중 입장 지연, 무응답, 연결 끊김을 확인해 드려요.
          </DialogDescription>
        </DialogHeader>
        {offline && <p role="alert">연결이 끊겼어요. 다시 연결되면 접수할 수 있어요.</p>}
        {error && <p role="alert">{error}</p>}
        {result.error ? (
          <div role="alert">
            <p>{result.error}</p>
            <Button variant="outline" onClick={reload}>
              새로고침
            </Button>
          </div>
        ) : !result.data ? (
          <p role="status">접수 내역 확인 중…</p>
        ) : item ? (
          <>
            <div role="status" className="space-y-2 rounded-xl bg-muted/50 p-3">
              <p className="font-semibold text-gold">
                {remedies[item.remedy]} · {statuses[item.status]}
              </p>
              <p>{issues[item.issue]}</p>
              <p>
                접수 번호 {item.id.slice(0, 8).toUpperCase()} · {timeLabel(item.openedAt)} (한국
                시간)
              </p>
              <p>{explanation[item.status]}</p>
              {item.responded && (
                <p>
                  {teacher && item.response
                    ? "전달한 상황 · " + responses[item.response]
                    : "선생님이 운영팀에 상황을 전달했어요."}
                </p>
              )}
            </div>
            {!teacher && item.status === "open" && item.remedy !== "refund" && (
              <>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="size-5 mt-1 shrink-0"
                    disabled={busy}
                    checked={escalate}
                    onChange={(e) => setEscalate(e.target.checked)}
                  />
                  문제가 해결되지 않아 이 접수 건을 환불 검토로 변경할게요.
                </label>
                {escalate && (
                  <Button
                    onClick={submit}
                    disabled={busy || offline || result.loading}
                    variant="outlineGold"
                  >
                    {busy ? "접수 중…" : "환불 검토로 변경"}
                  </Button>
                )}
              </>
            )}
            {teacher && item.status === "open" && !item.responded && (
              <>
                <label>
                  운영팀에 전달할 상황
                  <select
                    disabled={busy}
                    value={reply}
                    onChange={(e) => setReply(e.target.value as Response)}
                    className={field}
                  >
                    <option value="">상황 선택</option>
                    {Object.entries(responses).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <p>한 번만 전달할 수 있어요. 선택한 내용은 운영팀에서만 확인해요.</p>
                <Button
                  variant="gold"
                  disabled={!reply || busy || offline || result.loading}
                  onClick={submit}
                >
                  {busy ? "전달 중…" : "운영팀에 전달"}
                </Button>
              </>
            )}
          </>
        ) : teacher ? (
          <p>접수된 요청이 없어요. 요청이 들어오면 여기서 운영팀에 상황을 전달할 수 있어요.</p>
        ) : cancel ? (
          <p>이 예약은 취소됐어요.</p>
        ) : (
          <>
            <label>
              어떤 문제가 있었나요?
              <select
                className={field}
                disabled={busy}
                value={issue}
                onChange={(e) => setIssue(e.target.value as TimeCase["issue"])}
              >
                <option value="">사유 선택</option>
                {Object.entries(issues).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <fieldset disabled={busy}>
              <legend>어떤 도움이 필요하세요?</legend>
              <div className="mt-1 grid grid-cols-3 gap-1.5">
                {Object.entries(remedies).map(([key, label]) => (
                  <Button
                    key={key}
                    aria-pressed={key === remedy}
                    variant={key === remedy ? "gold" : "outline"}
                    className="h-auto min-h-11 px-1 [word-break:keep-all]"
                    onClick={() => setRemedy(key as TimeCase["remedy"])}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </fieldset>
            <p className="text-muted-foreground">
              {remedy === "alternative"
                ? "선생님과 다른 시간을 협의하도록 요청해요. 지금 일정이 자동으로 변경되지는 않아요."
                : remedy === "refund"
                  ? "운영자가 실제 입금과 상담 진행 상황을 확인해요. 요청만으로 취소되거나 돈이 송금되지는 않아요."
                  : "운영팀에 상황 확인을 요청해요. 이 화면을 열거나 요청해도 상담 시간은 멈추지 않아요."}{" "}
              예약당 한 번만 접수할 수 있어요. 선생님에게도 요청 항목이 표시돼요.
            </p>
            <Button
              variant="gold"
              disabled={!issue || !remedy || busy || offline || result.loading}
              onClick={submit}
            >
              {busy ? "접수 중…" : remedy ? remedies[remedy] + " 요청 접수" : "보호 요청 접수"}
            </Button>
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/support"
            search={{ topic: "booking" }}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center underline"
          >
            고객센터 문의 (새 탭)
          </Link>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>
              {closed
                ? "닫기"
                : room.stage === "waiting" && room.joined
                  ? "계속 기다리기"
                  : "상담방으로"}
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
