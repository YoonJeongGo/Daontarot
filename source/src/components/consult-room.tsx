import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowLeft, Clock3, ExternalLink, NotebookPen } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { getMyMiss } from "@/lib/consult-moderation";
import { supabase } from "@/integrations/supabase/client";
import {
  createRoomSync,
  remainingSeconds,
  ROOM_BODY_LIMIT,
  validRoomId,
  type RoomCommand,
  type RoomSnapshot,
} from "@/lib/consult-room";
import { inquiryRows, inquiryShouldSend } from "@/lib/inquiry-display";
import { useInquiryScroll, useInquiryViewport } from "@/lib/use-inquiry-layout";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { VoiceMatch } from "./voice-samples";
import { TimeProtection } from "./time-protection";
import { RoomCall } from "@/components/room-call";
import { Button } from "./ui/button";
import { ChatComposerGuide } from "./chat-composer-guide";
import { Textarea } from "./ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./ui/alert-dialog";

const date = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "long",
  day: "numeric",
});
const clock = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  hour: "numeric",
  minute: "2-digit",
});
const status = {
  unpaid: "입금 대기",
  upcoming: "입장 전",
  waiting: "입장 대기",
  active: "상담 중",
  ended: "상담 종료",
  cancelled: "예약 취소",
};
const empty: RoomSnapshot["messages"] = [];
const two = (n: number) => String(n).padStart(2, "0");

/** The participant endpoint never returns the staff's private review note. */
function MissedConsultation({ actorId, room }: { actorId: string; room: RoomSnapshot }) {
  const [review, setReview] = useState<Awaited<ReturnType<typeof getMyMiss>>>();
  const [failed, setFailed] = useState(false);
  const [retry, refresh] = useState(0);
  // Follow this room's existing visibility, reconnect and polling cycle.
  useEffect(() => {
    let current = true;
    getMyMiss(actorId, room.bookingId)
      .then((result) => {
        if (!current) return;
        if (result && result.bookingId !== room.bookingId) throw new Error("booking mismatch");
        setReview(result);
        setFailed(false);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [actorId, room.bookingId, room.received, retry]);
  const amount = review?.amount.toLocaleString("ko-KR") + "원";
  const details =
    review &&
    {
      open: [
        "운영팀 검토 대상",
        "운영팀이 입장 기록과 실제 입금 내역을 확인한 뒤 환불 여부를 결정해요.",
      ],
      closed: [
        "검토 종료",
        "환불 승인 없이 검토가 끝났어요. 추가로 확인할 내용은 고객센터에 알려 주세요.",
      ],
      refund_pending: ["환불 승인 · 송금 대기", amount + " 환불이 승인됐어요. 송금 완료 전이에요."],
      refunded: ["환불 완료", "운영팀이 " + amount + " 환불 송금을 완료했다고 기록했어요."],
    }[review.status];
  if (review === null && room.stage === "cancelled" && !failed) return null;
  return (
    <section
      aria-label="실시간 상담 처리 상태"
      className="mx-auto max-w-sm space-y-2 rounded-xl border border-gold/25 bg-card p-4 text-left text-sm leading-relaxed"
    >
      {failed ? (
        <div role="alert">
          <p>처리 상태를 확인하지 못했어요.</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => {
              setFailed(false);
              setReview(undefined);
              refresh((n) => n + 1);
            }}
          >
            다시 확인
          </Button>
        </div>
      ) : review === undefined ? (
        <p role="status">처리 상태 확인 중…</p>
      ) : review && details ? (
        <div role="status" className="space-y-2">
          <p className="font-semibold text-gold">{details[0]}</p>
          <p>
            {review.kind === "both_absent"
              ? "두 분 모두 입장 기록이 없어요."
              : "손님만 입장한 기록이 있어요."}
          </p>
          <p>{details[1]}</p>
        </div>
      ) : (
        <p>확인할 수 있는 검토 내역이 없어요. 상담을 받지 못했다면 고객센터에 알려 주세요.</p>
      )}
      <Link className="inline-flex py-2 underline" to="/support" search={{ topic: "booking" }}>
        고객센터에 문의
      </Link>
    </section>
  );
}

export function ConsultRoom({ bookingId }: { bookingId: string }) {
  const { user, loading, error } = useAuth();
  const viewport = useInquiryViewport();
  const id = bookingId.toLowerCase();
  return (
    <main className="fixed inset-x-0 z-40 overflow-hidden bg-background" style={viewport}>
      <div className="mx-auto flex h-full min-h-0 max-w-3xl flex-col border-x border-gold/10">
        {loading ? (
          <p role="status" className="m-auto">
            계정을 확인하고 있어요.
          </p>
        ) : error || !validRoomId(id) || !user ? (
          <section className="m-auto space-y-4 p-5">
            <h1 className="font-display text-xl">상담 채팅방</h1>
            <p>
              {error ||
                (!validRoomId(id)
                  ? "예약 주소를 확인해 주세요."
                  : "예약한 계정이나 담당 선생님 계정으로 로그인해 주세요.")}
            </p>
            {!user && validRoomId(id) && (
              <Button asChild variant="gold">
                <Link to="/login" search={{ redirectTo: "/consult-room/" + id }}>
                  로그인
                </Link>
              </Button>
            )}
            <Button asChild variant="ghost">
              <Link to="/mypage">마이페이지</Link>
            </Button>
          </section>
        ) : (
          <Conversation
            key={user.id + ":" + id}
            bookingId={id}
            actorId={user.id}
            compact={typeof viewport.height === "number" && viewport.height < 440}
          />
        )}
      </div>
    </main>
  );
}

function Conversation({
  bookingId,
  actorId,
  compact,
}: {
  bookingId: string;
  actorId: string;
  compact: boolean;
}) {
  const [data, setData] = useState<RoomSnapshot | null>(null);
  const [denied, setDenied] = useState(false);
  const [epoch, retry] = useState(0);
  const [offline, setOffline] = useState(false);
  const [draft, setDraft] = useState("");
  const [pendingAction, setPendingAction] = useState<RoomCommand["action"] | null>(null);
  const busy = pendingAction !== null;
  const [notice, setNotice] = useState("");
  const [now, tick] = useState(() => performance.now());
  const editor = useRef<HTMLTextAreaElement>(null);
  const restoreEditor = useRef(false);
  const sync = useRef<ReturnType<typeof createRoomSync> | null>(null);
  const attempt = useRef<Extract<RoomCommand, { action: "send" }> | null>(null);
  const refreshRoom = useCallback(() => sync.current?.refresh(), []);
  const markRead = useCallback((through: number) => sync.current?.acknowledge(through), []);
  const scroll = useInquiryScroll(data?.messages ?? empty, markRead);
  const { jumpToLatest } = scroll;
  const { clear } = useUnsavedChanges(draft, {
    enabled: data?.stage === "active",
    dirty: !!draft.trim(),
    pending: busy,
  });

  useEffect(() => {
    let active = true;
    let nextDelay = 2000;
    let timer = 0;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    const clearAttempt = (accepted?: string) => {
      attempt.current = null;
      setDraft((old) => (accepted && old.trim() !== accepted ? old : ""));
      clear("");
      setNotice("");
    };
    const client = createRoomSync(actorId, bookingId, {
      update(room) {
        if (!active) return;
        setOffline(false);
        setData(room);
        tick(room.received);
        if (
          attempt.current &&
          room.messages.some((m) => m.mine && m.nonce === attempt.current?.nonce)
        )
          clearAttempt(attempt.current.body);
        nextDelay =
          room.stage === "active" || room.stage === "waiting" || room.stage === "unpaid"
            ? 2000
            : room.stage === "upcoming"
              ? Math.max(1000, Math.min(15000, remainingSeconds(room) * 1000))
              : 30000;
        if (room.stage !== "active" && (room.stage !== "waiting" || room.joined)) clearAttempt();
      },
      denied() {
        if (!active) return;
        setData(null);
        clearAttempt();
        setPendingAction(null);
        setDenied(true);
        active = false;
        window.clearTimeout(timer);
        if (channel) {
          void supabase.removeChannel(channel);
          channel = undefined;
        }
      },
      failed(action) {
        if (!active) return;
        if (action === "read" || action === "seen") setOffline(true);
        else
          setNotice(
            action === "send"
              ? "전송 여부를 확인하지 못했어요. 같은 내용으로 다시 보내면 중복을 방지해요."
              : "상태 변경을 확인하지 못했어요. 최신 상태를 확인한 뒤 다시 시도해 주세요.",
          );
      },
      settled(command, ok) {
        if (!active) return;
        setPendingAction(null);
        if (ok) {
          setNotice("");
          if (command.action === "send") {
            clearAttempt();
            jumpToLatest();
            if (restoreEditor.current && document.activeElement === document.body)
              editor.current?.focus({ preventScroll: true });
          }
        }
      },
    });
    sync.current = client;
    setDenied(false);
    setOffline(false);
    const refresh = () => {
      if (active && document.visibilityState === "visible") client.refresh();
    };
    const poll = () => {
      if (!active) return;
      refresh();
      timer = window.setTimeout(poll, nextDelay);
    };
    client.refresh();
    timer = window.setTimeout(poll, 2000);
    const disconnected = () => {
      if (active) setOffline(true);
    };
    window.addEventListener("offline", disconnected);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    // Only receive invalidation signals. The transcript is always read as the
    // authenticated participant through consult_room, even after reconnect.
    try {
      channel = supabase.channel("consult:" + bookingId + ":" + crypto.randomUUID());
      channel
        .on(
          "postgres_changes",
          {
            schema: "public",
            table: "consult_signals",
            event: "*",
            filter: "booking_id=eq." + bookingId,
          },
          refresh,
        )
        .subscribe((s) => {
          if (s === "SUBSCRIBED") refresh();
        });
    } catch {
      /* Polling remains active when Realtime is unavailable. */
    }
    return () => {
      active = false;
      client.close();
      sync.current = null;
      window.clearTimeout(timer);
      window.removeEventListener("offline", disconnected);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [actorId, bookingId, epoch, clear, jumpToLatest]);

  const stage = data?.stage;
  const remaining = data ? remainingSeconds(data, now) : 0;
  const timed = stage === "active" || stage === "waiting" || stage === "upcoming";
  useEffect(() => {
    if (!timed) return;
    const timer = window.setInterval(() => tick(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timed]);
  const expired = timed && remaining === 0;
  const canChat = stage === "active" && !expired;
  useLayoutEffect(() => {
    const field = editor.current;
    if (!field) return;
    field.style.height = "auto";
    if (draft) field.style.height = field.scrollHeight + 2 + "px";
  }, [draft, canChat, compact]);
  useEffect(() => {
    if (expired) sync.current?.refresh();
  }, [expired, stage]);
  function submit(command: RoomCommand) {
    if (expired || busy || offline) return;
    if (sync.current?.submit(command)) {
      setPendingAction(command.action);
      setNotice("");
    }
  }
  const tooLong = draft.length > ROOM_BODY_LIMIT;
  const canSubmit = canChat && !tooLong && !!draft.trim() && !busy && !offline;
  const sendLabel =
    pendingAction === "send" ? "보내는 중" : notice && attempt.current ? "다시 보내기" : "보내기";
  function send() {
    if (!canSubmit) return;
    const body = draft.trim();
    restoreEditor.current = !!editor.current?.form?.contains(document.activeElement);
    if (attempt.current?.body !== body)
      attempt.current = { action: "send", nonce: crypto.randomUUID(), body };
    submit(attempt.current);
  }
  if (!data) {
    return (
      <section className="m-auto space-y-4 p-6">
        <h1 className="font-display text-2xl">상담 채팅방</h1>
        {denied || offline ? (
          <>
            <p role="alert">
              {denied
                ? "이 예약에 접근할 수 없어요. 예약 계정과 담당 선생님을 확인해 주세요."
                : "상담방에 연결하지 못했어요. 네트워크 상태를 확인해 주세요."}
            </p>
            <Button variant="outline" onClick={() => retry((n) => n + 1)}>
              다시 시도
            </Button>
          </>
        ) : (
          <p role="status">상담방을 확인하고 있어요.</p>
        )}
        <Button asChild variant="ghost">
          <Link to="/mypage">마이페이지</Link>
        </Button>
      </section>
    );
  }
  const teacher = data.role === "teacher";
  const peer = teacher ? "손님" : data.counselorName + " 선생님";
  const openAt = new Date(data.opensAt);
  const instant = data.mode === "instant";
  const closed = data.stage === "ended" || data.stage === "cancelled";
  const missed =
    instant &&
    closed &&
    !(teacher ? data.joined : data.peerJoined) &&
    Date.parse(data.serverTime) >= Date.parse(data.endsAt);
  const back = teacher ? "/counselor-dashboard" : instant && !closed ? "/instant" : "/mypage";
  const backLabel = teacher
    ? "선생님 대시보드"
    : back === "/instant"
      ? "실시간 상담"
      : "마이페이지";
  const showRoomTools = data.stage === "waiting" || data.stage === "active";
  const notes = !missed && data.stage !== "cancelled" && data.stage !== "unpaid" && (
    <Button size="sm" variant={closed ? "outlineGold" : "ghost"} asChild>
      <Link
        to="/consultation/$bookingId"
        params={{ bookingId }}
        target={canChat ? "_blank" : undefined}
        rel={canChat ? "noopener noreferrer" : undefined}
        title={canChat ? "상담 기록을 새 탭에서 열기" : undefined}
      >
        <NotebookPen aria-hidden="true" />
        <span
          className={
            compact && canChat
              ? "sr-only"
              : !closed && showRoomTools
                ? "sr-only sm:not-sr-only"
                : ""
          }
        >
          상담 기록
        </span>
        {canChat && (
          <>
            <ExternalLink aria-hidden="true" className="hidden sm:inline" />
            <span className="sr-only"> (새 탭)</span>
          </>
        )}
      </Link>
    </Button>
  );
  const showClock = (data.stage === "waiting" || data.stage === "active") && !expired;
  return (
    <>
      <header
        className="shrink-0 border-b border-gold/20 bg-card px-3 pb-2"
        style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}
      >
        <div className="flex items-center gap-1">
          <Button asChild variant="ghost" size="icon">
            <Link to={back} aria-label={backLabel} title={backLabel}>
              <ArrowLeft aria-hidden="true" />
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display font-semibold">
              {teacher ? "손님과의 상담" : peer}
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              {instant ? "실시간 상담" : "예약 상담"}
              {teacher && " · " + data.counselorName + " 선생님"}
              {!showClock && (
                <span role="status" className="text-gold">
                  {" "}
                  · <span>{expired ? "상태 확인 중" : status[data.stage]}</span>
                </span>
              )}
            </p>
          </div>
          {(showRoomTools || closed) && (
            <TimeProtection actorId={actorId} room={data} offline={offline} />
          )}
          {!closed && notes}
        </div>
        {showClock && (
          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 px-1 text-sm">
            <span role="status" className="text-gold">
              {status[data.stage]}
            </span>
            <span className="flex items-center gap-1 tabular-nums">
              <Clock3 aria-hidden="true" className="size-4" />
              {data.stage === "waiting" ? "입장 마감까지" : "남은 시간"}{" "}
              {two(Math.floor(remaining / 60))}:{two(remaining % 60)}
            </span>
            {canChat && teacher && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="ghost" disabled={busy || offline}>
                    {pendingAction === "finish" ? "종료 확인 중…" : "상담 종료"}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>상담을 종료할까요?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {draft.trim() && "보내지 않은 메시지가 사라져요. "}두 분의 채팅과 통화가 모두
                      끝나요. 종료하면 대화와 상담 기록은 읽을 수만 있어요.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>계속 상담하기</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy || offline}
                      onClick={() => submit({ action: "finish" })}
                    >
                      종료 확정
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        )}
        {canChat && remaining <= 60 && (
          <p role="status" className="mt-1 px-1 text-sm font-semibold text-gold">
            1분 이내에 상담이 끝나요.{!compact && !offline && " 작성 중인 메시지를 보내 주세요."}
          </p>
        )}
      </header>
      {canChat && !offline && (
        <div className={compact ? "shrink-0 max-h-[22%] overflow-y-auto" : "shrink-0"}>
          <RoomCall
            bookingId={bookingId}
            actorId={actorId}
            role={data.role}
            onAccessChanged={refreshRoom}
          />
        </div>
      )}
      {offline && (
        <div
          id="consult-offline"
          className="flex items-center justify-between gap-2 bg-accent px-3 text-sm"
          role="alert"
        >
          {canChat
            ? "연결을 확인 중이에요. 연결되면 메시지를 보내 주세요."
            : "연결을 다시 확인하고 있어요."}
          <Button size="sm" variant="ghost" onClick={() => sync.current?.refresh()}>
            새로고침
          </Button>
        </div>
      )}
      <div
        ref={scroll.viewportRef}
        onScroll={scroll.onScroll}
        role="region"
        aria-label="상담 대화"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
        style={{ overflowAnchor: "none" }}
      >
        {data.stage === "unpaid" && (
          <section className="space-y-4 py-8 text-center">
            <p>
              {teacher
                ? "운영자의 실제 입금 확인을 기다리고 있어요."
                : "입금 후 운영자가 실제 입금을 확인하면 입장할 수 있어요. 이미 보고했다면 다시 송금하지 마세요."}
            </p>
            {!teacher && (
              <Button asChild variant="gold">
                <Link to="/payments/checkout" search={{ bookingId }}>
                  입금 상태 확인
                </Link>
              </Button>
            )}
          </section>
        )}
        {(data.stage === "upcoming" || data.stage === "waiting") && (
          <section className="mx-auto my-4 max-w-sm space-y-4 rounded-2xl border border-gold/20 bg-card p-5 text-center">
            {!data.joined && (
              <p className="text-sm text-muted-foreground">
                {data.stage === "upcoming"
                  ? date.format(openAt) + " · " + clock.format(openAt) + " (한국 시간)"
                  : data.peerJoined
                    ? peer + "이 먼저 입장했어요."
                    : expired
                      ? "입장 가능 여부를 확인하고 있어요."
                      : "지금 입장할 수 있어요."}
              </p>
            )}
            {data.stage === "upcoming" ? (
              <>
                <p>예약 시각이 되면 입장 버튼이 나타나요.</p>
                {!expired && remaining <= 3600 && (
                  <p className="text-sm font-medium tabular-nums text-gold">
                    입장까지 {two(Math.floor(remaining / 60))}:{two(remaining % 60)}
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { who: "나", joined: data.joined },
                    { who: peer, joined: data.peerJoined },
                  ].map((person) => (
                    <div
                      key={person.who}
                      className="min-w-0 space-y-1 rounded-xl bg-background p-3"
                    >
                      <p className="truncate text-sm">{person.who}</p>
                      <p className={person.joined ? "text-gold" : "text-muted-foreground"}>
                        {person.joined ? "입장 완료" : "입장 전"}
                      </p>
                    </div>
                  ))}
                </div>
                {data.joined ? (
                  <p role="status" className="text-sm">
                    상대방이 입장하면 상담이 시작돼요.
                  </p>
                ) : (
                  <Button
                    className="w-full"
                    variant="gold"
                    disabled={expired || busy || offline}
                    onClick={() => submit({ action: "join" })}
                  >
                    {busy ? "입장 확인 중…" : "상담방 입장"}
                  </Button>
                )}
                {!expired && !data.joined && (
                  <p className="text-sm text-muted-foreground">
                    두 분이 입장하면 대화를 시작할 수 있어요. 늦게 입장하면 상담 시간이 짧아질 수
                    있어요.
                  </p>
                )}
                {!teacher && data.joined && !data.peerJoined && (
                  <p className="text-sm text-muted-foreground">
                    기다리기 어려우면 위의 <strong>시간 보호</strong>에서 다른 시간 협의나 환불
                    검토를 요청할 수 있어요.
                  </p>
                )}
                {instant && !teacher && data.joined && !data.peerJoined && (
                  <div className="space-y-2 text-left text-sm leading-relaxed text-muted-foreground">
                    <p>
                      나가도 입장 기록은 남아요. 실시간 상담에서 다시 들어올 수 있지만, 선생님이
                      입장하면 시간이 흐르니 이 화면에서 기다려 주세요.
                    </p>
                    <p>
                      마감까지 선생님이 입장하지 않으면 운영팀의 검토 대상이 돼요. 처리 상태는
                      마이페이지의 지난 상담에서 확인할 수 있어요.
                    </p>
                    <Link
                      to="/support"
                      search={{ topic: "booking" }}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex py-2 text-foreground underline"
                    >
                      고객센터에 문의 (새 탭)
                    </Link>
                  </div>
                )}
                {instant && teacher && !data.joined && data.peerJoined && (
                  <p className="text-sm text-muted-foreground">
                    손님이 기다리고 있어요. 마감까지 입장하지 않으면 운영팀의 검토 대상이 돼요.
                  </p>
                )}
              </>
            )}
          </section>
        )}
        {canChat && !data.messages.length && (
          <p role="status" className="p-4 text-center text-sm text-muted-foreground">
            두 분 모두 입장했어요. 첫 인사를 건네보세요.
          </p>
        )}
        <Transcript messages={data.messages} peer={peer} seen={data.peerSeen} />
        {data.hasMore && (
          <p role="status" className="py-3 text-center text-sm">
            대화를 이어서 불러오고 있어요.
          </p>
        )}
        {closed && (
          <div className="space-y-3 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              {data.stage === "cancelled"
                ? "이 예약은 취소됐어요."
                : !data.joined || !data.peerJoined
                  ? "입장할 수 있는 시간이 지났어요."
                  : "상담이 종료되어 대화와 기록을 읽을 수만 있어요."}
            </p>
            {missed && <MissedConsultation actorId={actorId} room={data} />}
            {!teacher && data.joined && data.peerJoined && data.stage === "ended" && (
              <VoiceMatch actorId={actorId} bookingId={bookingId} />
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {notes}
              <Button asChild variant="ghost" size="sm">
                <Link to={back}>{teacher ? "선생님 상담실로" : "내 예약 보기"}</Link>
              </Button>
            </div>
          </div>
        )}
      </div>
      {!scroll.atLatest && (
        <Button variant="secondary" size="sm" className="mb-2 self-center" onClick={jumpToLatest}>
          <ArrowDown aria-hidden="true" />
          {scroll.newMessages ? "새 메시지 " + scroll.newMessages + "개" : "최신 대화로"}
        </Button>
      )}
      {notice && (
        <p id="consult-notice" role="alert" className="px-4 py-2 text-sm text-gold">
          {notice}
        </p>
      )}
      {canChat && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="shrink-0 border-t border-border bg-card p-3"
          style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        >
          <div className="flex items-end gap-2">
            <Textarea
              ref={editor}
              value={draft}
              className="max-h-[min(8rem,24dvh)] min-h-11 min-w-0 flex-1 resize-none rounded-2xl bg-secondary/60 px-3.5 py-2.5 text-base leading-6"
              rows={1}
              autoComplete="off"
              placeholder="메시지"
              aria-label="상담 메시지 입력"
              aria-invalid={tooLong}
              aria-describedby={[
                "consult-hint",
                offline && "consult-offline",
                notice && "consult-notice",
              ]
                .filter(Boolean)
                .join(" ")}
              readOnly={busy}
              onChange={(e) => {
                setDraft(e.target.value);
                setNotice("");
              }}
              onKeyDown={(e) => {
                if (
                  !inquiryShouldSend(
                    e.nativeEvent,
                    window.matchMedia?.("(pointer: coarse)").matches ?? false,
                  )
                )
                  return;
                e.preventDefault();
                send();
              }}
            />
            <Button
              type="submit"
              variant="gold"
              className="max-w-[40%] rounded-2xl px-3"
              aria-label={`메시지 ${sendLabel}`}
              disabled={!canSubmit}
            >
              {sendLabel}
            </Button>
          </div>
          <ChatComposerGuide id="consult-hint" length={draft.length} limit={ROOM_BODY_LIMIT} />
        </form>
      )}
    </>
  );
}

// Reuse the inquiry messenger's time, grouping, and read rules. Keep the
// consultation transcript out of the timer and composer render loop.
const Transcript = memo(function Transcript({
  messages,
  peer,
  seen,
}: {
  messages: RoomSnapshot["messages"];
  peer: string;
  seen: number;
}) {
  const rows = useMemo(() => inquiryRows(messages, seen, null), [messages, seen]);
  return (
    <ol aria-label="상담 메시지" role="log" aria-live="polite" aria-relevant="additions">
      {rows.map(({ message, date, time, first, last, read }) => (
        <li
          key={message.seq}
          data-inquiry-seq={message.seq}
          className={first ? "pt-4 first:pt-0" : "pt-1"}
        >
          {date && (
            <div className="mb-4 flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              <time dateTime={message.createdAt}>{date}</time>
              <span className="h-px flex-1 bg-border" />
            </div>
          )}
          {!message.mine && first && (
            <p
              aria-hidden="true"
              className="mb-1 break-words text-xs font-medium text-muted-foreground"
            >
              {peer}
            </p>
          )}
          <div
            className={
              message.mine ? "flex flex-row-reverse items-end gap-1.5" : "flex items-end gap-1.5"
            }
          >
            <div
              className={
                "min-w-0 max-w-[76%] rounded-2xl px-3.5 py-2.5 text-[0.95rem] leading-relaxed sm:max-w-[65%] " +
                (message.mine
                  ? "rounded-tr-sm bg-gold text-gold-foreground"
                  : "rounded-tl-sm bg-secondary text-secondary-foreground")
              }
            >
              <span className="sr-only">{message.mine ? "나" : peer}</span>
              <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {message.body}
              </p>
            </div>
            <div className={last ? "shrink-0 text-right text-xs text-muted-foreground" : "sr-only"}>
              {message.mine && (
                <span className={read ? "block" : "block text-gold"}>
                  {read ? "읽음" : "미읽음"}
                </span>
              )}
              <time dateTime={message.createdAt}>{time}</time>
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
});
