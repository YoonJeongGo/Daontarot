import { InstantReplies } from "./voice-samples";
import { DepositReviewNotice, VerificationDeadline } from "./deposit-review-notice";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Radio,
  Clock3,
  CalendarDays,
  RefreshCw,
  Users,
  MessageCircle,
  ChevronRight,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  activeTicket,
  DeskError,
  syncDesk,
  ticketLabels,
  ticketLabel,
  timeLeft,
  type Snapshot,
  type Command,
  type Ticket,
  type Offer,
} from "@/lib/instant-consult";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { ConsultRoomLink } from "./consult-room-link";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";

const panel = "min-w-0 space-y-4 rounded-2xl border border-gold/20 bg-card/60 p-4 sm:p-5";
const money = (n: number) => n.toLocaleString("ko-KR") + "원";
const clock = (s: string) =>
  new Date(s).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
const statusStyle = "inline-flex items-center gap-1.5 text-sm font-medium text-gold";
const decisionTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
type Decision = { title: string; detail: string; confirm: string; command: Command };
type Agenda = {
  listedBookings?: ReadonlySet<string>;
  onBookings?: (items: Ticket[]) => void;
};
type Props = { actor: string; teacher: boolean; profile: string | null } & Agenda;
// Keep a tab's lease through internal navigation, never across profiles or accounts.
// This token controls heartbeats only. The server checks actor and ownership.
let deskLease: { owner: string; id: string } | undefined;
function leaseFor(actor: string, profile: string | null, teacher: boolean) {
  if (!teacher) return crypto.randomUUID();
  const owner = actor + ":" + profile;
  if (deskLease?.owner !== owner) deskLease = { owner, id: crypto.randomUUID() };
  return deskLease.id;
}
function useDesk({ actor, teacher, profile }: Props) {
  const [data, setData] = useState<Snapshot | null>(null),
    [error, setError] = useState(""),
    [problem, setProblem] = useState(""),
    [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const lease = useRef(""),
    mounted = useRef(false),
    pending = useRef(false),
    inflight = useRef<AbortController | null>(null);
  const nextPulse = useRef(0),
    offset = useRef(0),
    run = useRef<(command?: Command) => Promise<void>>(async () => {});
  run.current = async (command?: Command) => {
    if (!mounted.current || pending.current || (!command && inflight.current)) return;
    const pulse =
      teacher &&
      Date.now() >= nextPulse.current &&
      document.visibilityState === "visible" &&
      data?.offers[0]?.mine &&
      data.offers[0].online;
    const cmd: Command = command ?? { action: teacher ? (pulse ? "pulse" : "desk") : "list" };
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    if (command) {
      pending.current = true;
      setBusy(true);
      setProblem("");
    }
    try {
      if (!lease.current) lease.current = leaseFor(actor, profile, teacher);
      const result = await syncDesk(actor, profile, lease.current, cmd, controller.signal);
      if (!mounted.current || inflight.current !== controller) return;
      if (cmd.action === "open" || cmd.action === "pulse") nextPulse.current = Date.now() + 25000;
      offset.current = Date.parse(result.serverTime) - Date.now();
      setNow(Date.now() + offset.current);
      setError("");
      setData(result);
    } catch (e) {
      if (!mounted.current || inflight.current !== controller) return;
      const reason = e instanceof DeskError ? e : new DeskError("");
      if (reason.code === "AUTH") setData(null);
      if (command)
        setProblem(
          command.action === "accept" && reason.code === "PRICE"
            ? "신청 당시와 상담료가 달라 수락할 수 없어요. 현재 금액을 확인해 주세요."
            : command.action === "accept" && reason.code === "UNAVAILABLE"
              ? "지금은 수락할 수 없어요. 접수 상태와 상담 일정을 확인해 주세요."
              : reason.message,
        );
      else setError(reason.message);
    } finally {
      window.clearTimeout(timeout);
      if (controller === inflight.current) {
        inflight.current = null;
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  };
  useEffect(() => {
    mounted.current = true;
    const refresh = () => {
      if (document.visibilityState !== "hidden") void run.current();
    };
    refresh();
    const id = window.setInterval(refresh, 3000),
      second = window.setInterval(() => setNow(Date.now() + offset.current), 1000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      mounted.current = false;
      inflight.current?.abort();
      inflight.current = null;
      pending.current = false;
      window.clearInterval(id);
      window.clearInterval(second);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, []);
  return {
    data,
    busy,
    error,
    problem,
    now,
    refresh: () => void run.current(),
    act: (cmd: Command) => void run.current(cmd),
  };
}
export function InstantConsole({ counselorId, ...agenda }: { counselorId: string } & Agenda) {
  const { user, loading } = useAuth();
  return !loading && user ? (
    <Desk
      key={user.id + ":" + counselorId}
      actor={user.id}
      teacher
      profile={counselorId}
      {...agenda}
    />
  ) : null;
}
export function InstantPage({ counselorId }: { counselorId?: string }) {
  const { user, loading, error, retryConnection } = useAuth();
  const back = counselorId ? "/instant?counselorId=" + counselorId : "/instant";
  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 pt-8 pb-28">
        <h1 className="font-display text-3xl font-semibold">실시간 상담</h1>
        {loading ? (
          <p role="status">계정 확인 중…</p>
        ) : error ? (
          <section className={panel}>
            <p role="alert">
              계정 정보를 확인하지 못했어요. 연결 상태를 확인한 뒤 다시 시도해 주세요.
            </p>
            <Button type="button" variant="outline" onClick={retryConnection}>
              연결 다시 시도
            </Button>
          </section>
        ) : !user ? (
          <section className={panel}>
            <p>로그인하면 지금 요청을 받는 선생님과 내 대기 순서를 확인할 수 있어요.</p>
            <p className="text-sm text-muted-foreground">
              선생님과 요금을 확인하고 신청하세요. 선생님이 수락한 뒤 입금 안내가 열려요.
            </p>
            <Button asChild variant="gold">
              <Link to="/login" search={{ redirectTo: back }}>
                로그인
              </Link>
            </Button>
            <Button variant="ghost" asChild>
              <Link to="/consult" search={counselorId ? { tarotistId: counselorId } : {}}>
                예약 상담
              </Link>
            </Button>
          </section>
        ) : (
          <Desk
            key={user.id + ":" + (counselorId ?? "all")}
            actor={user.id}
            teacher={false}
            profile={counselorId ?? null}
          />
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
function DeskNotice({ teacher, data }: { teacher: boolean; data: Snapshot }) {
  const latest = data.discipline?.latest;
  const until = data.discipline?.activeUntil;
  if (!latest && !until) return null;
  const subject = teacher ? "실시간 접수" : "실시간 신청";
  const headline = until
    ? "새 " + subject + " 정지"
    : latest?.action === "warn"
      ? "운영팀 경고"
      : subject + " 정지 해제";
  const detail = (
    <div className="mt-1 space-y-1 text-sm leading-relaxed">
      {until && (
        <p>
          {decisionTime.format(new Date(until))}까지 (한국 시간) · 이미 수락한 상담과 예약은 그대로
          이용할 수 있어요.
        </p>
      )}
      {latest && (
        <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
          {decisionTime.format(new Date(latest.createdAt))} · {latest.reason}
        </p>
      )}
      <Link to="/support" search={{ topic: "account" }} className="inline-flex py-2 underline">
        고객센터에 문의
      </Link>
    </div>
  );
  return until ? (
    <section className="rounded-xl border border-gold/25 bg-gold/5 px-4 py-3" role="status">
      <h3 className="font-semibold text-gold">{headline}</h3>
      {detail}
    </section>
  ) : (
    <details className="rounded-xl border border-border px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium">{headline} · 내용 보기</summary>
      {detail}
    </details>
  );
}

// Keep the queue card and the confirmation dialog in sync while a poll is running.
function acceptanceBlock(ticket: Ticket, desk: Offer | undefined, restricted: boolean) {
  if (restricted) return "접수 정지 중에는 새 요청을 수락할 수 없어요.";
  if (!desk?.online) return "접수를 열면 대기 중인 요청을 수락할 수 있어요.";
  if (ticket.price !== desk.price)
    return "신청 당시와 상담료가 달라 수락할 수 없어요. 현재 금액을 확인해 주세요.";
  if (ticket.position !== 1) return "먼저 신청한 손님부터 수락해 주세요.";
  if (!desk.free) return "다른 상담이나 휴무와 겹치면 수락할 수 없어요. 일정을 확인해 주세요.";
  return "";
}

function Desk(props: Props) {
  const { teacher, profile } = props;
  const { data, busy, error, problem, now, refresh, act } = useDesk(props);
  const [decision, ask] = useState<Decision | null>(null);
  const { listedBookings, onBookings } = props;
  const desk = data?.offers[0];
  const active = data?.items.filter(activeTicket) ?? [];
  const visible = active.filter(
    (t) => !teacher || !t.bookingId || !listedBookings?.has(t.bookingId),
  );
  const recent =
    data?.items
      .filter((t) => !activeTicket(t))
      .slice(-5)
      .reverse() ?? [];
  const online = !!desk?.online;
  // Only a fresh server snapshot can lift restrictions. Existing bookings remain actionable.
  const restricted = !!data?.discipline?.activeUntil;
  const disabled = busy || !!error;
  const accepted = active.find((t) => t.bookingId);
  // Only one copy of a booking is actionable. A different calendar day or
  // a missing schedule still leaves the live session within reach.
  useEffect(() => {
    if (teacher && onBookings) onBookings(data?.items.filter((t) => t.bookingId) ?? []);
  }, [teacher, onBookings, data]);
  function request(o: Offer) {
    ask({
      title: o.name + " 선생님께 신청할까요?",
      detail:
        "1명 · 30분 · " +
        money(o.price) +
        "입니다. 수락 후 5분 안에 입금과 보고를 마쳐 주세요. 실제 입금 확인 후 상담방이 열려요. 기본 대기는 15분이고 앞선 상담이 잡히면 예정 종료 15분 뒤까지 연장돼요.",
      confirm: "상담 신청",
      command: { action: "request", offer: o, nonce: crypto.randomUUID() },
    });
  }
  const retry = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      disabled={busy}
      onClick={refresh}
      aria-label="실시간 상담 새로고침"
    >
      <RefreshCw className="size-4" />
    </Button>
  );
  const feedback = error || problem;
  const cmd = decision?.command;
  const stale =
    cmd &&
    ("ticket" in cmd
      ? !active.some(
          (t) =>
            t.id === cmd.ticket.id &&
            t.state === cmd.ticket.state &&
            !(cmd.action === "withdraw" && (t.reportedAt || t.flaggedAt)) &&
            now < Date.parse(t.deadline) &&
            (cmd.action !== "accept" ||
              (cmd.ticket.price === t.price && !acceptanceBlock(t, desk, restricted))),
        )
      : cmd.action === "request"
        ? restricted ||
          active.length > 0 ||
          !data?.offers.some(
            (o) => o.id === cmd.offer.id && o.free && o.waiting < 20 && o.price === cmd.offer.price,
          )
        : cmd.action === "close" && !online);
  const bookingLink = (
    <Link
      to="/consult"
      search={profile ? { tarotistId: profile } : {}}
      className="inline-flex min-h-11 items-center gap-1.5 text-sm text-gold"
    >
      <CalendarDays className="size-4" />
      {profile ? "이 선생님 예약하기" : "예약 상담"}
    </Link>
  );
  return (
    <div className="min-w-0 space-y-5">
      {feedback && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/40 p-3 text-sm"
        >
          <span className="min-w-0 flex-1">{feedback}</span>
          {feedback.includes("마이페이지") ? (
            <Link className="underline" to="/mypage">
              프로필 확인
            </Link>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (problem) act({ action: teacher ? "desk" : "list" });
                else refresh();
              }}
            >
              다시 확인
            </Button>
          )}
        </div>
      )}
      {!data && !feedback && <p role="status">상담 내역을 확인하고 있어요.</p>}
      {teacher && desk && data && (
        <section className={panel} aria-label="실시간 상담">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Radio className="size-5 text-gold" />
              실시간 접수
              {!!desk.waiting && (
                <span className="rounded-full bg-gold/15 px-2 py-0.5 text-xs text-gold">
                  대기 {desk.waiting}명
                </span>
              )}
            </h2>
            <div className="flex items-center gap-1">
              {!restricted && (
                <Button
                  size="sm"
                  variant={online ? "outline" : accepted ? "outline" : "gold"}
                  disabled={disabled}
                  onClick={() =>
                    online
                      ? ask({
                          title: "접수를 닫을까요?",
                          detail: "대기 중인 요청은 거절되고 이미 수락한 상담은 유지돼요.",
                          confirm: "접수 닫기",
                          command: { action: "close" },
                        })
                      : act({ action: "open" })
                  }
                >
                  {online ? "접수 닫기" : "접수 열기"}
                </Button>
              )}
              {retry}
            </div>
          </div>
          <DeskNotice teacher data={data} />
          {!restricted && (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
              <span role="status" className="inline-flex items-center gap-2">
                <span
                  className={
                    "size-2 rounded-full " +
                    (online && desk.free ? "bg-emerald-400" : "bg-muted-foreground")
                  }
                />
                {!online ? "접수 닫힘" : desk.free ? "요청 받는 중" : "새 요청 일시 중지"}
              </span>
              <span className="text-muted-foreground">1명 · 30분 · {money(desk.price)}</span>
            </div>
          )}
          {!restricted && online && desk.mine && (
            <p className="text-sm text-muted-foreground">
              요청을 받으려면 이 화면을 열어 두세요. 연결이 90초 동안 끊기면 새 접수가 멈춰요.
            </p>
          )}
          {accepted?.bookingId && listedBookings?.has(accepted.bookingId) && (
            <a
              className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-gold/30 bg-gold/10 px-3 py-2 text-sm font-semibold text-gold"
              href={"#teacher-booking-" + accepted.bookingId}
            >
              <span className="min-w-0 truncate">
                {accepted.label} · {ticketLabel(accepted)}
              </span>
              <span className="inline-flex shrink-0 items-center">
                {accepted.state === "confirmed" ? "상담 일정으로" : "일정에서 확인"}
                <ChevronRight className="size-4" aria-hidden="true" />
              </span>
            </a>
          )}
          {!restricted && online && !desk.mine && (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => act({ action: "open" })}
            >
              이 화면에서 접수 이어받기
            </Button>
          )}
          {visible.map((t) => (
            <TicketCard
              key={t.id}
              ticket={t}
              teacher
              blockedReason={acceptanceBlock(t, desk, restricted)}
              disabled={disabled}
              ask={ask}
              now={now}
            />
          ))}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer py-1">접수 운영 안내</summary>
            <p className="mt-1 leading-relaxed">
              예약·휴무가 겹치면 수락할 수 없고, 일찍 끝내도 확보한 상담 시간이 지나야 다음 손님을
              받을 수 있어요.
            </p>
            {recent.some((t) => !t.bookingId) && (
              <ul className="mt-2 space-y-1">
                {recent
                  .filter((t) => !t.bookingId)
                  .map((t) => (
                    <li key={t.id}>
                      {t.label} · {clock(t.createdAt)} ·{" "}
                      {t.state === "declined" ? "접수 종료" : ticketLabels[t.state]}
                    </li>
                  ))}
              </ul>
            )}
          </details>
        </section>
      )}
      {!teacher &&
        data &&
        (active.length ? (
          <section className="mx-auto max-w-xl space-y-3" aria-label="내 실시간 신청">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">내 신청</h2>
              {retry}
            </div>
            {active.map((t) => (
              <TicketCard
                key={t.id}
                ticket={t}
                teacher={false}
                disabled={disabled}
                ask={ask}
                now={now}
              />
            ))}
            <DeskNotice teacher={false} data={data} />
          </section>
        ) : (
          <section className="space-y-4">
            <DeskNotice teacher={false} data={data} />
            {recent.length > 0 && (
              <section
                aria-label="최근 실시간 신청"
                className="rounded-xl border-l-2 border-gold/50 bg-card/60 px-4 py-3 text-sm"
              >
                <div role="status" className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong>{recent[0].label} 선생님</strong> · {ticketLabels[recent[0].state]}
                  </div>
                  {(recent[0].state === "completed" || recent[0].state === "ended") &&
                  recent[0].bookingId ? (
                    <Link
                      className="inline-flex min-h-11 items-center text-gold"
                      to="/consult-room/$bookingId"
                      params={{ bookingId: recent[0].bookingId }}
                    >
                      {recent[0].state === "ended" ? "입장·환불 확인" : "대화 내역 보기"}{" "}
                      <ChevronRight className="size-4" />
                    </Link>
                  ) : recent[0].bookingId ? (
                    <Link
                      className="text-gold"
                      to="/booking/$bookingId"
                      params={{ bookingId: recent[0].bookingId }}
                    >
                      예약 상세
                    </Link>
                  ) : null}
                </div>
                {(recent[0].state === "expired" || recent[0].state === "declined") &&
                  !recent[0].bookingId && (
                    <p className="mt-2 text-muted-foreground">
                      수락 전에 대기가 끝나 상담료가 청구되지 않아요.{" "}
                      {restricted
                        ? "예약 상담을 이용할 수 있어요."
                        : "다른 선생님이나 예약 상담을 선택해 주세요."}
                    </p>
                  )}
                {(recent[0].state === "cancelled" ||
                  (recent[0].state === "expired" && recent[0].bookingId)) && (
                  <p className="mt-2">
                    입금 후 취소됐다면{" "}
                    <Link className="underline" to="/mypage">
                      지난 상담
                    </Link>
                    에서 처리 상태를 확인해 주세요. 확인이 어렵다면 추가 이체 없이{" "}
                    <Link className="underline" to="/support" search={{ topic: "booking" }}>
                      고객센터
                    </Link>
                    로 문의해 주세요.
                  </p>
                )}
                {recent.length > 1 && (
                  <details className="mt-2 text-muted-foreground">
                    <summary className="cursor-pointer">이전 신청 {recent.length - 1}건</summary>
                    <ul>
                      {recent.slice(1).map((t) => (
                        <li
                          key={t.id}
                          className="mt-2 flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            {t.label} · {clock(t.createdAt)} · {ticketLabels[t.state]}
                          </span>
                          {t.bookingId && (t.state === "completed" || t.state === "ended") && (
                            <Link
                              className="text-gold"
                              to="/consult-room/$bookingId"
                              params={{ bookingId: t.bookingId }}
                            >
                              {t.state === "ended" ? "입장·환불 확인" : "대화 내역 보기"}
                            </Link>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-xl font-semibold">
                {profile ? "선택한 선생님" : "실시간 접수 중인 선생님"}
              </h2>
              <div className="flex items-center gap-3">
                {profile ? (
                  <Link to="/instant" className={statusStyle}>
                    전체 보기
                    <ChevronRight className="size-4" />
                  </Link>
                ) : data.offers.length ? (
                  bookingLink
                ) : null}
                {retry}
              </div>
            </div>
            {!data.offers.length && !error && (
              <div className={panel}>
                <p>
                  {profile
                    ? "선택한 선생님은 지금 실시간 요청을 받지 않아요."
                    : "지금 실시간 요청을 받는 선생님이 없어요."}
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  {bookingLink}
                  {profile ? (
                    <Link
                      to="/messages"
                      search={{ counselorId: profile }}
                      className="inline-flex min-h-11 items-center gap-2 text-sm"
                    >
                      <MessageCircle className="size-4" />
                      선생님께 문의
                    </Link>
                  ) : (
                    <Link to="/counselors" className="inline-flex min-h-11 items-center text-sm">
                      선생님 찾기
                    </Link>
                  )}
                </div>
              </div>
            )}
            {!restricted && <InstantReplies offers={data.offers} />}
            <div className={"grid gap-4 " + (data.offers.length > 1 ? "sm:grid-cols-2" : "")}>
              {data.offers
                .slice()
                .sort((a, b) => Number(b.free && b.waiting < 20) - Number(a.free && a.waiting < 20))
                .map((o) => {
                  const available = !restricted && o.free && o.waiting < 20;
                  return (
                    <article key={o.id} className={panel}>
                      <div className="flex items-center gap-3">
                        <div
                          aria-hidden="true"
                          className="grid size-12 shrink-0 place-items-center rounded-full bg-gold-gradient font-display text-xl font-semibold text-gold-foreground"
                        >
                          {o.name[0]}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-lg font-semibold [overflow-wrap:anywhere]">
                            <Link to="/counselors/$tarotistId" params={{ tarotistId: o.id }}>
                              {o.name} 선생님 <ChevronRight className="inline size-4" />
                            </Link>
                          </h3>
                          <p className="text-sm text-muted-foreground">
                            1명 · 30분 · {money(o.price)}
                          </p>
                        </div>
                      </div>
                      {!restricted && (
                        <div className="flex flex-wrap items-center gap-3 text-sm">
                          <span className={available ? statusStyle : "text-muted-foreground"}>
                            {available
                              ? "신청 가능"
                              : o.waiting >= 20
                                ? "대기 마감"
                                : "실시간 접수 일시 중지"}
                          </span>
                          {!!o.waiting && (
                            <span className="inline-flex items-center gap-1">
                              <Users className="size-4" />
                              대기 {o.waiting}명
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {available && (
                          <Button
                            className="grow"
                            variant="gold"
                            disabled={disabled}
                            onClick={() => request(o)}
                          >
                            실시간 신청
                          </Button>
                        )}
                        <Button
                          asChild
                          variant={available ? "ghost" : "outlineGold"}
                          className={available ? "" : "grow"}
                        >
                          <Link to="/consult" search={{ tarotistId: o.id }}>
                            {available ? "예약" : "예약 시간 보기"}
                          </Link>
                        </Button>
                        <Button variant="ghost" asChild>
                          <Link to="/messages" search={{ counselorId: o.id }}>
                            <MessageCircle />
                            문의
                          </Link>
                        </Button>
                      </div>
                    </article>
                  );
                })}
            </div>
          </section>
        ))}
      <AlertDialog
        open={!!decision}
        onOpenChange={(v) => {
          if (!v) ask(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{decision?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {stale
                ? "신청 상태가 바뀌었어요. 돌아가서 현재 상태를 확인해 주세요."
                : decision?.detail}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>돌아가기</AlertDialogCancel>
            <AlertDialogAction
              disabled={disabled || !!stale}
              onClick={() => {
                if (decision && !stale) act(decision.command);
              }}
            >
              {decision?.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
function TicketCard({
  ticket: t,
  teacher,
  blockedReason,
  disabled,
  ask,
  now,
}: {
  ticket: Ticket;
  teacher: boolean;
  blockedReason?: string;
  disabled: boolean;
  ask: (x: Decision) => void;
  now: number;
}) {
  const queued = t.state === "queued",
    reviewing = t.state === "pending_payment" && !!(t.reportedAt || t.flaggedAt),
    unpaid = t.state === "pending_payment" && !reviewing,
    reviewExpired = reviewing && !!t.verifyBy && now >= Date.parse(t.verifyBy),
    expired = now >= Date.parse(t.deadline);
  return (
    <article
      className={
        teacher
          ? "space-y-3 rounded-xl border border-gold/25 bg-gold/5 p-4"
          : "space-y-4 rounded-2xl border border-gold/25 bg-card/70 p-5"
      }
    >
      {!teacher && (
        <ol aria-label="실시간 상담 진행 단계" className="grid grid-cols-3 gap-1.5 pb-2">
          {["수락 대기", reviewing ? "입금 확인" : "입금 보고", "상담방 입장"].map((step, i) => {
            const current = queued ? 0 : unpaid || reviewing ? 1 : 2;
            return (
              <li
                key={step}
                aria-current={i === current ? "step" : undefined}
                className={
                  "space-y-2 text-center text-xs " +
                  (i === current ? "font-semibold text-gold" : "text-muted-foreground")
                }
              >
                <div className={"h-1 rounded-full " + (i <= current ? "bg-gold" : "bg-muted")} />
                <div>{step}</div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 break-all font-medium">
          {t.bookingId ? (
            <Link
              to="/booking/$bookingId"
              params={{ bookingId: t.bookingId }}
              className="inline-flex min-h-11 items-center gap-1 hover:text-gold"
            >
              {t.label}
              {teacher ? "" : " 선생님"} · {money(t.price)}
              <ChevronRight className="size-4 text-muted-foreground" />
              <span className="sr-only">예약 상세</span>
            </Link>
          ) : (
            <>
              {t.label}
              {teacher ? "" : " 선생님"} · {money(t.price)}
            </>
          )}
        </div>
        <div className={statusStyle} role="status">
          {reviewExpired
            ? "입금 확인 기한 종료"
            : t.state === "confirmed" && expired
              ? "상태 확인 중"
              : ticketLabel(t)}
          {queued ? " · " + t.position + "번째" : ""}
        </div>
      </div>
      {t.state !== "confirmed" && !reviewing && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Clock3 className="size-4" />
          {queued ? "대기 마감" : "보고 마감"} {clock(t.deadline)} ·{" "}
          <span className="tabular-nums">
            {expired ? "상태 확인 중" : timeLeft(t.deadline, now) + " 남음"}
          </span>
        </div>
      )}
      {!teacher && queued && !expired && (
        <p className="text-sm text-muted-foreground">
          {t.position > 1 ? "앞에 " + (t.position - 1) + "명이 있어요. " : ""}선생님이 수락하면
          여기에 입금 안내가 표시돼요.
        </p>
      )}
      {teacher && queued && !expired && blockedReason && (
        <p className="text-sm text-muted-foreground">{blockedReason}</p>
      )}
      {reviewing && t.verifyBy && <VerificationDeadline verifyBy={t.verifyBy} now={now} />}
      {reviewing && teacher && !t.verifyBy && (
        <p className="text-sm">
          운영자가 입금을 확인하고 있어요. 예약 확정 후 상담방을 열 수 있어요.
        </p>
      )}
      {reviewing && !teacher && (
        <DepositReviewNotice flagged={!!t.flaggedAt} expired={reviewExpired} />
      )}
      {teacher && unpaid && !expired && (
        <p className="text-sm">
          손님의 입금 보고 후 운영자가 입금을 확인하면 상담방을 열 수 있어요.
        </p>
      )}
      {t.state === "confirmed" && (
        <p className="text-sm">
          {expired
            ? "입장 기한이 지났어요. 상담방에서 처리 상태를 확인해 주세요."
            : "처음이라면 상담방에서 입장 버튼을 눌러 주세요. 두 분이 모두 입장하면 상담이 시작돼요."}
        </p>
      )}
      {unpaid && !teacher && (
        <p className="text-sm">
          {expired
            ? "기한이 지났어요. 이미 입금했다면 추가 이체 없이 고객센터에 문의해 주세요."
            : "선생님이 수락했어요. 기한 안에 이체하고 입금 보고까지 마쳐 주세요. 운영자가 입금을 확인한 뒤 입장할 수 있어요."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {teacher && queued && (
          <>
            <Button
              variant="gold"
              disabled={disabled || expired || !!blockedReason}
              onClick={() =>
                ask({
                  title: "실시간 상담을 수락할까요?",
                  detail:
                    t.label +
                    " · 30분 · " +
                    money(t.price) +
                    "입니다. 손님의 보고 기한은 5분이에요. 운영자가 입금을 확인한 후 입장할 수 있어요.",
                  confirm: "수락하기",
                  command: { action: "accept", ticket: t },
                })
              }
            >
              수락
            </Button>
            <Button
              variant="outline"
              disabled={disabled || expired}
              onClick={() =>
                ask({
                  title: "요청을 거절할까요?",
                  detail:
                    t.label + (t.label === "손님" ? "" : " 님") + "에게 거절 알림이 전송돼요.",
                  confirm: "거절하기",
                  command: { action: "decline", ticket: t },
                })
              }
            >
              거절
            </Button>
          </>
        )}
        {unpaid && !teacher && expired && (
          <Button variant="outline" asChild>
            <Link to="/support" search={{ topic: "booking" }}>
              고객센터에 문의
            </Link>
          </Button>
        )}
        {unpaid && !teacher && t.bookingId && !expired && (
          <Button variant="gold" asChild>
            <Link to="/payments/checkout" search={{ bookingId: t.bookingId }}>
              입금 안내 · 보고
            </Link>
          </Button>
        )}
        {!teacher && !expired && (queued || unpaid) && (
          <Button
            variant="ghost"
            disabled={disabled || expired}
            onClick={() =>
              ask({
                title: queued ? "대기를 취소할까요?" : "미입금 신청을 취소할까요?",
                detail: queued
                  ? "대기 순서가 사라져요."
                  : "이미 이체했다면 취소하지 말고 입금 보고를 마쳐 주세요.",
                confirm: "취소하기",
                command: { action: "withdraw", ticket: t },
              })
            }
          >
            {queued ? "대기 취소" : "미입금 취소"}
          </Button>
        )}
        {t.state === "confirmed" && t.bookingId && (
          <ConsultRoomLink
            bookingId={t.bookingId}
            label={expired ? "상담 상태 확인" : "상담방 열기"}
          />
        )}
        {!teacher && (
          <Button asChild variant="outline">
            <Link
              to="/messages"
              search={{ counselorId: t.counselorId, bookingId: t.bookingId ?? undefined }}
            >
              선생님께 문의
            </Link>
          </Button>
        )}
      </div>
    </article>
  );
}
