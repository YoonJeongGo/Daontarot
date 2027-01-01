import { createFileRoute, defaultStringifySearch, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2, CheckCircle2, Circle, ArrowRight } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import {
  TeacherWeeklyAvailability,
  type AvailabilityRow,
} from "@/components/teacher-weekly-availability";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { CounselorBookingOption } from "@/components/counselor-booking-option";
import { CounselorChatTrialOffer } from "@/components/counselor-chat-trial-offer";
import { ChatTrialHistory } from "@/components/reserve/chat-trial-history";
import { TarotistDateSchedule } from "@/components/tarotist-date-schedule";
import { TarotistCustomerBlocks } from "@/components/tarotist-customer-blocks";
import { TarotistReviewWorkspace } from "@/components/tarotist-reviews";
import { TarotistPresence } from "@/components/tarotist-presence";

import { CalendarPreview } from "@/components/teacher-calendar-preview";
import {
  loadScheduleProfiles,
  loadTeacherHours,
  loadBookingStats,
  watchBookingStats,
  type TrackedEvents,
  type TarotistRow,
} from "@/lib/teacher-schedule-data";
import { availabilitySearch } from "@/lib/counselor-bookings";

export { CalendarPreview };

export const Route = createFileRoute("/tarotist-availability")({
  validateSearch: availabilitySearch,
  head: () => ({
    meta: [
      { title: "가용시간 관리 — 다온신타로" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: AvailabilityPage,
});

function AvailabilityPage() {
  const { user } = useAuth();
  const { profile, view, date } = Route.useSearch();
  return (
    <AvailabilityWorkspace
      key={`${user?.id ?? "guest"}:${profile ?? "list"}:${view ?? "schedule"}`}
      selectedId={profile}
      requestedDate={date}
      reviewsOnly={view === "reviews"}
    />
  );
}

function AvailabilityWorkspace({
  selectedId,
  requestedDate,
  reviewsOnly,
}: {
  selectedId?: string;
  requestedDate?: string;
  reviewsOnly: boolean;
}) {
  const { user, loading: authLoading } = useAuth();
  const ownerId = user?.id;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const accountRef = useRef(user?.id);
  accountRef.current = user?.id;
  const navigate = useNavigate();
  const [tarotist, setTarotist] = useState<TarotistRow | null>(null);
  const [profiles, setProfiles] = useState<TarotistRow[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [rows, setRows] = useState<AvailabilityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<{ total: number; paid: number; completed: number }>({
    total: 0,
    paid: 0,
    completed: 0,
  });

  // 상담사가 실시간으로 추적할 상태 선택 (기본: 모두 선택, localStorage에서 복원)
  const TRACKED_EVENTS_STORAGE_KEY = "tarotist-availability:tracked-events";

  const [trackedEvents, setTrackedEvents] = useState<TrackedEvents>(() => {
    if (typeof window === "undefined") {
      return { created: true, paid: true, completed: true };
    }
    try {
      const raw = window.localStorage.getItem(TRACKED_EVENTS_STORAGE_KEY);
      if (!raw) return { created: true, paid: true, completed: true };
      const parsed = JSON.parse(raw);
      return {
        created: typeof parsed?.created === "boolean" ? parsed.created : true,
        paid: typeof parsed?.paid === "boolean" ? parsed.paid : true,
        completed: typeof parsed?.completed === "boolean" ? parsed.completed : true,
      };
    } catch {
      return { created: true, paid: true, completed: true };
    }
  });

  // 선택이 바뀌면 localStorage에 저장
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(TRACKED_EVENTS_STORAGE_KEY, JSON.stringify(trackedEvents));
    } catch {
      // 저장 실패는 무시
    }
  }, [trackedEvents]);

  const refreshStats = async (tarotistId: string) => {
    const requestedAccount = accountRef.current;

    const row = await loadBookingStats(tarotistId);
    if (row && active.current && requestedAccount === accountRef.current) setStats(row);
  };
  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    setTarotist(null);
    setProfiles([]);
    setLoadError(false);
    setRows([]);
    setStats({ total: 0, paid: 0, completed: 0 });
    if (!ownerId) {
      navigate({
        to: "/login",
        search: {
          redirectTo:
            "/tarotist-availability" +
            defaultStringifySearch({
              profile: selectedId,
              view: reviewsOnly ? "reviews" : undefined,
              date: requestedDate,
            }),
        },
      });
      return;
    }
    const load = async () => {
      setLoading(true);

      const owned = await loadScheduleProfiles(ownerId);
      if (cancelled) return;
      setProfiles(owned);
      const t = selectedId
        ? owned.find((row) => row.id === selectedId)
        : owned.length === 1
          ? owned[0]
          : null;
      if (!t) {
        setLoading(false);
        return;
      }
      if (reviewsOnly) {
        setTarotist(t);
        setLoading(false);
        return;
      }

      const avail = await loadTeacherHours(t.id);
      if (cancelled) return;
      setTarotist(t);
      setRows(avail);
      await refreshStats(t.id);
      if (cancelled) return;
      setLoading(false);
    };
    void load().catch(() => {
      if (!cancelled) {
        setLoadError(true);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ownerId, authLoading, navigate, selectedId, retry, reviewsOnly, requestedDate]);

  // 본인 예약 변경 중, 상담사가 선택한 상태에 대해서만 통계 실시간 갱신
  useEffect(() => {
    if (!tarotist || reviewsOnly) return;
    // 아무 것도 선택되지 않았으면 구독하지 않음
    if (!trackedEvents.created && !trackedEvents.paid && !trackedEvents.completed) {
      return;
    }

    return watchBookingStats(tarotist.id, trackedEvents, () => {
      void refreshStats(tarotist.id);
    });
  }, [tarotist, trackedEvents, reviewsOnly]);

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader teacherPage />
        <main className="flex-1 flex items-center justify-center">
          <p role="status" className="flex items-center gap-2">
            <Loader2 aria-hidden className="h-6 w-6 motion-safe:animate-spin text-gold" />
            {reviewsOnly ? "후기 정보를 불러오고 있어요." : "상담 일정을 불러오고 있어요."}
          </p>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (loadError || !tarotist || tarotist.ownerId !== ownerId) {
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader teacherPage />
        <main className="flex-1 container mx-auto px-4 py-12 max-w-2xl">
          <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-8 text-center">
            <h1 className="font-display text-2xl font-semibold mb-3">
              {loadError
                ? reviewsOnly
                  ? "상담 프로필을 불러오지 못했어요"
                  : "일정을 불러오지 못했어요"
                : profiles.length
                  ? "상담 프로필 선택"
                  : "연결된 상담 프로필이 없어요"}
            </h1>
            {loadError ? (
              <Button variant="outline" onClick={() => setRetry((n) => n + 1)}>
                다시 불러오기
              </Button>
            ) : profiles.length ? (
              <>
                <p className="text-muted-foreground">
                  {selectedId
                    ? "요청한 프로필에 접근할 수 없어요. 내 프로필을 선택해 주세요."
                    : reviewsOnly
                      ? "후기를 확인할 프로필을 선택해 주세요."
                      : "일정을 관리할 프로필을 선택해 주세요."}
                </p>
                <ul className="my-5 space-y-2" aria-label="내 상담 프로필">
                  {profiles.map((p) => (
                    <li key={p.id}>
                      <Link
                        className="block rounded-lg border px-4 py-2 break-words"
                        to="/tarotist-availability"
                        search={{
                          profile: p.id,
                          view: reviewsOnly ? "reviews" : undefined,
                          date: requestedDate,
                        }}
                      >
                        {p.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-muted-foreground mb-6">
                {reviewsOnly
                  ? "담당 후기를 확인할 상담 프로필이 없습니다."
                  : "등록한 상담 프로필이 있어야 가용시간을 관리할 수 있어요."}
              </p>
            )}
            <Link to="/" className="text-gold hover:underline">
              홈으로 돌아가기
            </Link>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (reviewsOnly)
    return (
      <div className="min-h-screen flex flex-col">
        <SiteHeader teacherPage />
        <main className="flex-1 container mx-auto max-w-3xl px-4 py-12 space-y-5">
          <h1 className="break-words text-2xl font-semibold">{tarotist.name} · 담당 후기</h1>
          {profiles.length > 1 && (
            <Link
              to="/tarotist-availability"
              search={{ view: "reviews", date: requestedDate }}
              className="underline"
            >
              프로필 다시 선택
            </Link>
          )}
          <TarotistReviewWorkspace tarotistId={tarotist.id} />
          <Link to="/mypage" className="block underline">
            마이페이지
          </Link>
        </main>
        <SiteFooter />
      </div>
    );

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader teacherPage />
      <main className="flex-1 container mx-auto px-4 py-12 max-w-3xl">
        <header className="mb-6 space-y-3">
          <h1 className="font-display text-3xl font-semibold">가용시간 관리</h1>
          <div className="flex flex-wrap items-center gap-x-4 text-sm">
            <strong className="break-words">{tarotist.name} 선생님</strong>
            {profiles.length > 1 && (
              <Link
                className="inline-flex min-h-11 items-center text-gold underline"
                to="/tarotist-availability"
                search={{ date: requestedDate }}
              >
                프로필 다시 선택
              </Link>
            )}
            <Link
              className="inline-flex min-h-11 items-center text-gold underline"
              to="/counselor-profile"
              search={{ counselorId: tarotist.id }}
            >
              내 상담사 소개 관리
            </Link>
          </div>
          <nav aria-label="일정 관리 바로가기" className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <a href="#teacher-exceptions">날짜별 휴무·임시 운영</a>
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href="#teacher-weekly">주간 가용시간</a>
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href="#teacher-preview">예약 현황·내보내기</a>
            </Button>
          </nav>
        </header>
        <div className="mb-8 space-y-6" key={tarotist.id}>
          <TarotistPresence tarotistId={tarotist.id} />
          <div id="teacher-exceptions" tabIndex={-1} className="scroll-mt-24">
            <TarotistDateSchedule
              key={requestedDate}
              tarotistId={tarotist.id}
              initialDate={requestedDate}
            />
          </div>
          <TeacherWeeklyAvailability tarotistId={tarotist.id} rows={rows} onChange={setRows} />
          <CounselorBookingOption key={`${user?.id}:${tarotist.id}`} counselorId={tarotist.id} />
          {user && (
            <CounselorChatTrialOffer
              key={`trial-offer:${user.id}:${tarotist.id}`}
              userId={user.id}
              counselorId={tarotist.id}
            />
          )}
          {user && (
            <ChatTrialHistory
              key={`trial-history:${user.id}:${tarotist.id}`}
              userId={user.id}
              counselorId={tarotist.id}
            />
          )}
          <TarotistCustomerBlocks tarotistId={tarotist.id} />
          <TarotistReviewWorkspace tarotistId={tarotist.id} />
        </div>
        {/* 온보딩 안내 + 다음 단계 체크리스트 */}
        <section className="rounded-2xl border border-gold/30 bg-gradient-to-br from-gold/10 via-card/40 to-mystic/10 backdrop-blur-sm p-5 mb-6">
          <h2 className="font-display text-lg font-semibold mb-1">첫 예약 준비</h2>
          <p className="text-sm text-muted-foreground mb-4">
            아래 체크리스트를 따라 진행하시면 첫 예약을 받을 준비가 끝납니다.
          </p>
          {/* 실시간 추적 이벤트 선택 */}
          <div className="rounded-lg border border-gold/20 bg-background/40 p-3 mb-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-medium text-muted-foreground">
                예약 통계를 자동으로 갱신할 때
              </p>
              {(() => {
                const isDefault =
                  trackedEvents.created && trackedEvents.paid && trackedEvents.completed;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setTrackedEvents({ created: true, paid: true, completed: true });
                      toast.success("기본값(예약 생성/입금 확인/완료)으로 복원되었습니다");
                    }}
                    disabled={isDefault}
                    className="text-xs text-gold hover:underline disabled:text-muted-foreground disabled:no-underline disabled:cursor-not-allowed"
                  >
                    선택 초기화
                  </button>
                );
              })()}
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                { key: "created" as const, label: "예약 생성" },
                { key: "paid" as const, label: "입금 확인" },
                { key: "completed" as const, label: "완료" },
              ].map((opt) => {
                const active = trackedEvents[opt.key];
                return (
                  <button
                    key={opt.key}
                    aria-pressed={active}
                    type="button"
                    onClick={() =>
                      setTrackedEvents((prev) => ({ ...prev, [opt.key]: !prev[opt.key] }))
                    }
                    className={`min-h-11 text-sm px-3 py-1.5 rounded-full border transition-all ${
                      active
                        ? "border-gold bg-gold/20 text-gold"
                        : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40"
                    }`}
                  >
                    {active ? "✓ " : ""}
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          <ol className="space-y-3">
            {[
              {
                done: rows.some((r) => r.is_active),
                title: "1. 주간 가용시간 등록",
                desc: "최소 한 개 이상의 활성 시간대를 등록하면 예약 화면에 노출됩니다.",
              },
              {
                done: stats.total > 0,
                title: "2. 첫 예약 접수",
                desc:
                  stats.total > 0
                    ? `지금까지 ${stats.total}건의 예약이 들어왔습니다.`
                    : "고객이 예약을 생성하면 자동으로 완료 처리됩니다. 먼저 예약 화면에서 노출 상태를 확인해보세요.",
                action: { label: "예약 화면 열기", to: "/consult" as const },
              },
              {
                done: stats.paid > 0,
                title: "3. 입금 확인 완료",
                desc:
                  stats.paid > 0
                    ? `${stats.paid}건의 예약이 입금 확인되어 확정 상태입니다.`
                    : "운영자가 입금 내역을 확인한 후 예약이 확정됩니다.",
              },
              {
                done: stats.completed > 0,
                title: "4. 첫 응대 완료",
                desc:
                  stats.completed > 0
                    ? `${stats.completed}건의 상담을 완료하셨습니다. 수고하셨습니다!`
                    : "확정된 예약을 응대하고 완료 처리되면 자동으로 체크됩니다.",
                action: { label: "마이페이지", to: "/mypage" as const },
              },
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                {step.done ? (
                  <CheckCircle2 className="h-5 w-5 text-gold shrink-0 mt-0.5" />
                ) : (
                  <Circle className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-medium ${step.done ? "text-gold" : ""}`}>
                    {step.title}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">{step.desc}</p>
                  {step.action && (
                    <Link
                      to={step.action.to}
                      className="inline-flex items-center gap-1 text-xs text-gold hover:underline mt-1.5"
                    >
                      {step.action.label}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* 달력 미리보기 - 주간 반복 가용시간을 날짜별 슬롯으로 시각화 */}
        <CalendarPreview
          key={`${user?.id}:${tarotist.id}:${requestedDate ?? "today"}`}
          rows={rows}
          tarotistId={tarotist.id}
          initialDate={requestedDate}
        />
      </main>
      <SiteFooter />
    </div>
  );
}
