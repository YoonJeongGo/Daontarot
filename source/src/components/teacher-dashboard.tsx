import { VerificationDeadline } from "./deposit-review-notice";
import { depositReview } from "@/lib/deposit-review";
import { useEffect, useRef, useCallback, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  RefreshCw,
  Star,
  UserRound,
  Wallet,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { kstParts } from "@/lib/booking-slots";
import { formatBookingDate, parseYmd } from "@/lib/format-booking-date";
import { counselorBookingLabels } from "@/lib/counselor-bookings";
import { teacherDayFn, teacherProfilesFn } from "@/lib/teacher-inbox.functions";
import { supabase } from "@/integrations/supabase/client";
import { InstantConsole } from "@/components/instant-consult";
import { TeacherBookingActions, TeacherBookingMode } from "./teacher-booking-actions";
import type { Ticket } from "@/lib/instant-consult";
import { useTeacherInbox } from "@/lib/use-teacher-inbox";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { supportInput, SupportLoadState } from "./support-ui";
import { Button } from "./ui/button";
import { cn } from "@/lib/utils";

type Search = { profile?: string; date?: string };
type Props = { search: Search; change: (next: Search) => void };
type DayBooking = Awaited<ReturnType<typeof teacherDayFn>>[number];

const panel = "min-w-0 rounded-2xl border border-gold/20 bg-card/60 p-4 sm:p-5";
const shortcut =
  "flex min-h-12 items-center gap-2 rounded-xl border border-gold/15 bg-card/40 px-3 text-sm hover:bg-gold/10 focus-visible:ring-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-gold";

export function TeacherDashboard(props: Props) {
  const { user, loading, error } = useAuth();
  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader teacherPage />
      <main className="container mx-auto w-full max-w-5xl flex-1 space-y-5 px-4 py-7 sm:py-10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-display text-3xl font-semibold">선생님 상담실</h1>
          <Link
            to="/mypage"
            className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-gold"
          >
            마이페이지 <ChevronRight size={16} />
          </Link>
        </div>
        {loading ? (
          <p role="status">계정을 확인하고 있어요.</p>
        ) : error ? (
          <p role="alert">계정을 확인하지 못했어요. 다시 로그인해 주세요.</p>
        ) : !user ? (
          <section className={panel}>
            <p className="mb-4">
              상담사 계정으로 로그인하면 실시간 요청과 담당 예약을 확인할 수 있어요.
            </p>
            <Button variant="gold" asChild>
              <Link to="/login" search={{ redirectTo: "/counselor-dashboard" }}>
                로그인
              </Link>
            </Button>
            <Button variant="ghost" asChild>
              <Link to="/staff-login">상담사 아이디로 로그인</Link>
            </Button>
          </section>
        ) : (
          <TeacherProfiles key={user.id} actorId={user.id} {...props} />
        )}
      </main>
      <SiteFooter />
    </div>
  );
}

function TeacherProfiles({ actorId, search, change }: Props & { actorId: string }) {
  const get = useServerFn(teacherProfilesFn);
  const result = useCommunityLoad(
    "teacher-profiles:" + actorId,
    true,
    async () => {
      const data = await get();
      if (data.actorId !== actorId) throw Error("계정이 변경되었습니다.");
      return data;
    },
    true,
    true,
  );
  const data = result.data;
  if (!data) return <SupportLoadState {...result} />;
  if (!data.profiles.length)
    return (
      <section className={panel}>
        {data.hasHistoryAccess ? (
          <>
            <p>
              현재 활동 중인 상담 프로필이 없어요. 이전 예약은 담당 예약 내역에서 확인할 수 있어요.
            </p>
            <Button variant="outlineGold" className="mt-3" asChild>
              <Link to="/counselor-bookings">담당 예약 내역</Link>
            </Button>
          </>
        ) : (
          <>
            <p>이 계정에 연결된 상담 프로필이 없어요.</p>
            <Button variant="outlineGold" className="mt-3" asChild>
              <Link to="/counselor-apply">상담사 입점 신청</Link>
            </Button>
          </>
        )}
      </section>
    );
  const profile = search.profile
    ? data.profiles.find((p) => p.id === search.profile)
    : data.profiles.length === 1
      ? data.profiles[0]
      : null;
  return (
    <>
      {(data.profiles.length > 1 || !profile) && (
        <label className="block space-y-1 text-sm">
          <span>상담 프로필</span>
          <select
            className={supportInput}
            value={profile?.id ?? ""}
            onChange={(event) => change({ ...search, profile: event.target.value })}
          >
            {!profile && (
              <option value="" disabled>
                프로필 선택
              </option>
            )}
            {data.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {profile ? (
        <TeacherDesk
          key={profile.id}
          actorId={actorId}
          profile={profile}
          search={search}
          change={change}
        />
      ) : (
        <p role="status">
          {search.profile
            ? "선택한 프로필에 접근할 수 없어요. 내 프로필을 선택해 주세요."
            : "상담을 진행할 프로필을 선택해 주세요."}
        </p>
      )}
    </>
  );
}

// React to authorized booking events. A visible-tab timer also covers reconnects,
// server-side publications without DELETE events, and KST day changes.
function useBookingUpdates(profile: string, reload: () => void) {
  const [clock, setClock] = useState(() => kstParts());
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      setClock(kstParts());
      reload();
    };
    const interval = window.setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    const channel = supabase
      .channel("teacher-day:" + profile + ":" + crypto.randomUUID())
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bookings",
          filter: "tarotist_id=eq." + profile,
        },
        tick,
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") tick();
      });
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
      void supabase.removeChannel(channel);
    };
  }, [profile, reload]);
  return clock;
}

function priority(row: DayBooking, clock: ReturnType<typeof kstParts>) {
  const time = row.booking_time.slice(0, 5);
  const from = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  if (depositReview(row)) return 2;
  if (row.status === "confirmed") {
    if (
      row.booking_date === clock.dateKey &&
      (row.is_instant || from <= clock.minutes) &&
      clock.minutes < from + row.duration_min
    )
      return 0;
    if (
      row.booking_date > clock.dateKey ||
      (row.booking_date === clock.dateKey && from > clock.minutes)
    )
      return 1;
    return 3;
  }
  return row.status === "pending_payment" ? 2 : row.status === "completed" ? 4 : 5;
}

function adjacentDate(date: string, offset: -1 | 1) {
  const next = new Date(date + "T00:00:00Z");
  next.setUTCDate(next.getUTCDate() + offset);
  const key = next.toISOString().split("T")[0];
  return parseYmd(key) ? key : null;
}

function TeacherDesk({
  actorId,
  profile,
  search,
  change,
}: Props & { actorId: string; profile: { id: string; name: string } }) {
  const getDay = useServerFn(teacherDayFn);
  const id = profile.id;
  const date = search.date ?? kstParts().dateKey;
  const appointments = useCommunityLoad(
    `teacher-day:${actorId}:${id}:${date}`,
    true,
    () => getDay({ data: { actorId, counselorId: id, date } }),
    true,
    true,
  );
  const clock = useBookingUpdates(id, appointments.reload);
  const rows = appointments.data;
  const [instantBookings, setInstantBookings] = useState<Ticket[]>([]);
  const previousBookings = useRef<string | undefined>(undefined);
  const { reload } = appointments;
  const syncBookings = useCallback(
    (items: Ticket[]) => {
      const signature = JSON.stringify(
        items.map((item) => [
          item.bookingId,
          item.state,
          item.label,
          item.deadline,
          item.verifyBy,
          item.reportedAt,
          item.flaggedAt,
        ]),
      );
      if (previousBookings.current === signature) return;
      if (previousBookings.current !== undefined) reload();
      previousBookings.current = signature;
      setInstantBookings(items);
    },
    [reload],
  );
  const inbox = useTeacherInbox(actorId, id, rows?.map((row) => row.id) ?? []);
  const sorted = rows
    ?.slice()
    .sort(
      (a, b) =>
        priority(a, clock) - priority(b, clock) || a.booking_time.localeCompare(b.booking_time),
    );
  const today = date === clock.dateKey;
  const previous = adjacentDate(date, -1);
  const next = adjacentDate(date, 1);
  function selectDate(value: string | null) {
    if (value && parseYmd(value))
      change({ profile: id, date: value === clock.dateKey ? undefined : value });
  }
  // The live desk and calendar update separately. Keep the open-room button
  // on the desk while a calendar row is still showing an older payment status.
  const listedBookings = new Set(
    rows
      ?.filter(
        (row) =>
          row.payment_environment === "live" &&
          instantBookings.some(
            (ticket) => ticket.bookingId === row.id && ticket.state === row.status,
          ),
      )
      .map((row) => row.id),
  );
  return (
    <>
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-lg">
            <strong className="text-gold">{profile.name}</strong> 선생님
          </p>
          <nav aria-label="상담실 바로가기" className="flex items-center gap-4 text-sm text-gold">
            <a href="#teacher-agenda" className="inline-flex min-h-11 items-center gap-1.5">
              <CalendarDays className="size-4" />
              상담 일정
            </a>
            <a href="#teacher-messages" className="inline-flex min-h-11 items-center gap-1.5">
              <MessageCircle className="size-4" />
              {inbox.data?.unread ? "새 문의 " + inbox.data.unread + "개" : "고객 문의"}
            </a>
          </nav>
          <p className="text-sm text-muted-foreground tabular-nums">
            {formatBookingDate(clock.dateKey)} · {clock.time} 한국 시간
          </p>
        </div>
      </header>
      <InstantConsole counselorId={id} listedBookings={listedBookings} onBookings={syncBookings} />
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:items-start">
        <section
          id="teacher-agenda"
          tabIndex={-1}
          className={cn(panel, "scroll-mt-24 space-y-4")}
          aria-label="상담 일정"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              aria-live="polite"
              aria-atomic="true"
              className="font-display text-xl font-semibold"
            >
              {today ? "오늘 상담" : formatBookingDate(date) + " 상담"}
            </h2>
            <div className="flex items-center gap-1">
              <Link
                to="/counselor-bookings"
                search={{ profile: id, status: "all", page: 1 }}
                className="inline-flex min-h-11 items-center gap-1 text-sm text-gold"
              >
                전체 예약 <ChevronRight size={16} />
              </Link>
              <Button
                size="icon"
                variant="ghost"
                aria-label="상담 일정 새로고침"
                disabled={appointments.loading}
                onClick={appointments.reload}
              >
                <RefreshCw
                  aria-hidden
                  className={appointments.loading ? "motion-safe:animate-spin" : ""}
                />
              </Button>
            </div>
          </div>
          <div
            role="group"
            aria-label="상담 날짜 이동"
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="date"
              aria-label="상담 날짜"
              value={date}
              className={cn(supportInput, "min-h-11 w-full sm:w-40 sm:flex-1")}
              onChange={(event) => selectDate(event.target.value)}
            />
            <div className="grid w-full grid-cols-3 gap-1 sm:w-auto">
              <Button
                size="sm"
                variant="outline"
                className="gap-1 px-1"
                disabled={!previous}
                onClick={() => selectDate(previous)}
              >
                <ChevronLeft aria-hidden /> 전날
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={today}
                onClick={() => change({ profile: id })}
              >
                오늘
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="gap-1 px-1"
                disabled={!next}
                onClick={() => selectDate(next)}
              >
                다음 날 <ChevronRight aria-hidden />
              </Button>
            </div>
          </div>
          {!rows && <SupportLoadState {...appointments} />}
          {rows && rows.length > 0 && (
            <dl className="grid grid-cols-2 gap-y-3 rounded-xl bg-muted/40 py-3 sm:grid-cols-4">
              {(["confirmed", "pending_payment", "completed", "cancelled"] as const).map(
                (status) => (
                  <div key={status} className="text-center">
                    <dt className="text-xs text-muted-foreground">
                      {status === "pending_payment"
                        ? "입금 대기·확인 중"
                        : counselorBookingLabels[status]}
                    </dt>
                    <dd className="mt-1 font-semibold tabular-nums">
                      {
                        rows.filter(
                          (row) => (depositReview(row) ? "pending_payment" : row.status) === status,
                        ).length
                      }
                      건
                    </dd>
                  </div>
                ),
              )}
            </dl>
          )}
          {sorted &&
            (sorted.length ? (
              <ul aria-label="날짜별 상담 목록" className="space-y-3">
                {sorted.map((row) => {
                  const rank = priority(row, clock);
                  const current = rank === 0;
                  const past = rank === 3;
                  const live = instantBookings.find((ticket) => ticket.bookingId === row.id);
                  const review = depositReview({
                    ...row,
                    deposit_reported_at: live?.reportedAt ?? row.deposit_reported_at,
                    deposit_flagged_at: live?.flaggedAt ?? row.deposit_flagged_at,
                  });
                  return (
                    <li
                      key={row.id}
                      id={"teacher-booking-" + row.id}
                      tabIndex={-1}
                      className={cn(
                        "scroll-mt-24 rounded-xl border",
                        current && "border-gold/60 bg-gold/5",
                      )}
                    >
                      <Link
                        to="/booking/$bookingId"
                        params={{ bookingId: row.id }}
                        className="block rounded-xl p-4 hover:bg-gold/5"
                      >
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          {(!row.is_instant || live) && (
                            <strong className="break-all text-base tabular-nums">
                              {row.is_instant ? live?.label : row.booking_time.slice(0, 5)}
                            </strong>
                          )}
                          <TeacherBookingMode instant={row.is_instant} />
                          <span
                            className={cn(
                              "text-sm",
                              current ? "text-gold font-semibold" : "text-muted-foreground",
                            )}
                          >
                            {current
                              ? "지금 상담 시간"
                              : past
                                ? "상담 시간 지남"
                                : (review ?? counselorBookingLabels[row.status])}
                          </span>
                          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                            <span className="sr-only">예약 상세</span>
                            <ChevronRight size={16} />
                          </span>
                        </div>
                        {review &&
                          (live?.verifyBy ? (
                            <VerificationDeadline
                              now={Date.parse(clock.dateKey + "T" + clock.time + "+09:00")}
                              verifyBy={live.verifyBy}
                            />
                          ) : (
                            <p className="mt-1 text-sm text-gold">
                              운영자가 입금을 확인하면 상담방이 열려요.
                            </p>
                          ))}
                        {!review &&
                          row.status === "pending_payment" &&
                          live?.state === "pending_payment" && (
                            <p className="mt-1 text-sm text-gold">
                              입금 보고 마감{" "}
                              <time dateTime={live.deadline}>
                                {new Date(live.deadline).toLocaleTimeString("ko-KR", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  timeZone: "Asia/Seoul",
                                })}
                              </time>
                            </p>
                          )}
                        <p className="mt-1 text-sm text-muted-foreground">
                          {row.duration_min}분 · {row.party_size}명 ·{" "}
                          {row.price.toLocaleString("ko-KR")}원
                        </p>
                      </Link>
                      <TeacherBookingActions
                        schedule={row}
                        actorId={actorId}
                        canOpen={inbox.data?.startable?.includes(row.id)}
                        bookingId={row.id}
                        status={review ? "pending_payment" : row.status}
                        timing={
                          current ? "current" : past ? "past" : rank === 1 ? "upcoming" : undefined
                        }
                        roomId={inbox.links.get(row.id)}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p role="status" className="py-5 text-center text-sm text-muted-foreground">
                이 날짜에 예약된 상담이 없어요.
              </p>
            ))}
        </section>
        <section
          tabIndex={-1}
          id="teacher-messages"
          className={cn(panel, "scroll-mt-24")}
          aria-label="고객 문의"
        >
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <MessageCircle className="size-5 text-gold" />
            <h2 className="font-display text-xl font-semibold">고객 문의</h2>
            {inbox.data && (
              <span
                className={
                  inbox.data.unread > 0
                    ? "rounded-full bg-gold/10 px-2 py-1 text-xs text-gold"
                    : "sr-only"
                }
              >
                안 읽은 메시지 {inbox.data.unread}개
              </span>
            )}
          </div>
          {!inbox.data && <SupportLoadState {...inbox} />}
          {inbox.data &&
            (inbox.data.recent.length ? (
              <ul className="divide-y">
                {inbox.data.recent.map((room) => (
                  <li key={room.roomId}>
                    <Link
                      to="/messages/$roomId"
                      params={{ roomId: room.roomId }}
                      className="flex min-h-14 items-center justify-between gap-3 py-2 hover:text-gold"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{room.name}</p>
                        <time dateTime={room.updatedAt} className="text-xs text-muted-foreground">
                          {new Date(room.updatedAt).toLocaleString("ko-KR", {
                            timeZone: "Asia/Seoul",
                            month: "numeric",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                      </div>
                      {room.unread ? (
                        <span className="shrink-0 rounded-full bg-gold px-2 text-sm text-gold-foreground">
                          {room.unread}
                          <span className="sr-only">개 읽지 않음</span>
                        </span>
                      ) : (
                        <ChevronRight size={16} />
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-2 text-sm text-muted-foreground">아직 고객 문의가 없어요.</p>
            ))}
          <Button asChild variant="outline" className="mt-3 w-full">
            <Link to="/messages">전체 문의함 열기</Link>
          </Button>
        </section>
      </div>
      <nav aria-label="상담사 바로가기" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Link className={shortcut} to="/tarotist-availability" search={{ profile: id, date }}>
          <CalendarDays />
          일정 관리
        </Link>
        <Link className={shortcut} to="/counselor-profile" search={{ counselorId: id }}>
          <UserRound />
          소개 관리
        </Link>
        <Link
          className={shortcut}
          to="/tarotist-availability"
          search={{ profile: id, view: "reviews" }}
        >
          <Star />
          후기와 답글
        </Link>
        <Link className={shortcut} to="/settlements">
          <Wallet />
          상담 명세
        </Link>
      </nav>
    </>
  );
}
