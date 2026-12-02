import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "@/lib/booking-contracts";
import { isValidDateKey } from "@/lib/booking-slots";
import { useCommunityLoad } from "@/lib/use-community-load";
import { ChatTrialSlotPicker } from "./chat-trial-slot-picker";

const historyRows = z.array(
  z.object({
    id: z.string().uuid(),
    counselorId: z.string().uuid(),
    counselorName: z.string(),
    date: z.string().refine(isValidDateKey),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    party: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    active: z.boolean(),
    canReschedule: z.boolean(),
  }),
);
type Trial = z.infer<typeof historyRows>[number];
type Scope = { userId: string; counselorId?: string };
type Change = { kind: "move"; date: string; time: string } | { kind: "cancel" };
const changedEvent = "daon:chat-trials-changed";

async function loadRows({ userId, counselorId }: Scope) {
  const { data, error } = await bookingClient(supabase).rpc("list_chat_trials", {
    _actor: userId,
    _counselor_id: counselorId ?? null,
  });
  const result = historyRows.safeParse(data);
  if (
    error ||
    !result.success ||
    (counselorId && result.data.some((row) => row.counselorId !== counselorId))
  )
    throw new Error("체험 예약 내역을 확인하지 못했습니다.");
  return result.data;
}

export function ChatTrialHistory({
  userId,
  counselorId,
}: {
  userId: string | undefined;
  counselorId?: string;
}) {
  if (!userId) return null;
  return (
    <ScopedHistory
      key={userId + ":" + (counselorId ?? "")}
      userId={userId}
      counselorId={counselorId}
    />
  );
}

function ScopedHistory(scope: Scope) {
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label="15분 채팅 체험 예약 내역">
      <Button type="button" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        15분 채팅 체험 예약 내역
      </Button>
      {open && <HistoryList {...scope} />}
    </section>
  );
}

function HistoryList(scope: Scope) {
  const state = useCommunityLoad(
    "chat-trial-history:" + scope.userId + ":" + (scope.counselorId ?? ""),
    true,
    () => loadRows(scope),
    false,
  );
  const reload = state.reload;
  const mounted = useRef(false);
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    window.addEventListener(changedEvent, reload);
    return () => window.removeEventListener(changedEvent, reload);
  }, [reload]);

  function refresh() {
    setUncertain(false);
    reload();
  }
  async function commit(row: Trial, change: Change) {
    if (
      writing.current ||
      uncertain ||
      !row.active ||
      (change.kind === "move" && (scope.counselorId || !row.canReschedule))
    )
      return;
    writing.current = true;
    setPending(true);
    setNotice("");
    try {
      const { data, error } = await bookingClient(supabase).rpc("change_chat_trial", {
        _actor: scope.userId,
        _id: row.id,
        _revision: row.revision,
        _date: change.kind === "move" ? change.date : null,
        _time: change.kind === "move" ? change.time : null,
        _cancel: change.kind === "cancel",
      });
      if (error || data !== row.id) throw new Error();
      if (!mounted.current) return;
      setNotice(
        change.kind === "move" ? "체험 예약 일정을 변경했습니다." : "체험 예약을 취소했습니다.",
      );
      window.dispatchEvent(new Event(changedEvent));
    } catch {
      if (mounted.current) setUncertain(true);
    } finally {
      writing.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return (
    <div className="space-y-3">
      {notice && <p role="status">{notice}</p>}
      {uncertain && (
        <p role="alert">예약 변경 결과를 확인하지 못했습니다. 내역을 다시 조회해 주세요.</p>
      )}
      {state.loading && <p role="status">체험 예약 내역을 불러오는 중입니다.</p>}
      {state.error && <p role="alert">체험 예약 내역을 불러오지 못했습니다.</p>}
      {state.data &&
        (state.data.length ? (
          <ul className="space-y-3">
            {state.data.map((row) => (
              <TrialRow
                key={row.id + ":" + row.revision}
                row={row}
                counselor={!!scope.counselorId}
                disabled={pending || uncertain}
                commit={commit}
              />
            ))}
          </ul>
        ) : (
          <p>조회된 15분 체험 예약이 없습니다.</p>
        ))}
      <Button type="button" variant="outline" disabled={pending || state.loading} onClick={refresh}>
        체험 예약 내역 다시 조회
      </Button>
    </div>
  );
}

function TrialRow({
  row,
  counselor,
  disabled,
  commit,
}: {
  row: Trial;
  counselor: boolean;
  disabled: boolean;
  commit: (row: Trial, change: Change) => Promise<void>;
}) {
  const [action, setAction] = useState<Change["kind"] | null>(null);
  const [date, setDate] = useState(row.date);
  const [time, setTime] = useState("");
  const summary = `${row.counselorName} · ${row.date} ${row.time}`;
  return (
    <li className="space-y-2 rounded-md border p-3">
      <p className="font-semibold">{summary}</p>
      <p>
        15분 · {row.party}명 · 체험 금액 {row.total.toLocaleString("ko-KR")}원 ·{" "}
        {row.active ? "예약됨" : "취소됨"}
      </p>
      {row.active && (
        <fieldset disabled={disabled} className="space-y-2">
          <legend className="sr-only">{summary} 예약 관리</legend>
          {action === null && (
            <div className="flex flex-wrap gap-2">
              {!counselor && row.canReschedule && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setDate(row.date);
                    setTime("");
                    setAction("move");
                  }}
                >
                  일정 변경
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => setAction("cancel")}>
                예약 취소
              </Button>
            </div>
          )}
          {action === "move" && !counselor && row.canReschedule && (
            <>
              <ChatTrialSlotPicker
                counselorId={row.counselorId}
                date={date}
                time={time}
                onDateChange={(next) => {
                  setDate(next);
                  setTime("");
                }}
                onTimeChange={setTime}
              />
              <Button
                type="button"
                disabled={!date || !time || (date === row.date && time === row.time)}
                onClick={() => void commit(row, { kind: "move", date, time })}
              >
                선택한 일정으로 변경
              </Button>
            </>
          )}
          {action === "cancel" && (
            <>
              <p>
                {row.date} {row.time} 체험 예약을 취소할까요?
              </p>
              <Button type="button" onClick={() => void commit(row, { kind: "cancel" })}>
                체험 예약 취소 확인
              </Button>
            </>
          )}
          {action && (
            <Button type="button" variant="ghost" onClick={() => setAction(null)}>
              닫기
            </Button>
          )}
        </fieldset>
      )}
    </li>
  );
}
