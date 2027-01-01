import { BookingConnectionFailure } from "@/components/reserve/booking-connection-failure";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, useEffect, useRef, useCallback } from "react";
import { useServerFn } from "@tanstack/react-start";
import { format } from "date-fns";
import { ConsultSchedule } from "@/components/consult-schedule";
import { useConsultCalendar, useConsultSchedule } from "@/hooks/use-consult-schedule";
import {
  parseConsultSearch,
  consultReturn,
  consultProfileReturn,
  type ConsultPartySize,
  type ConsultSearch,
} from "@/lib/consult-navigation";
import { BOOKING_DURATION_MIN, estimateBookingPrice } from "@/lib/booking-price";
import { bookingOfferLabel, readBookingOffer } from "@/lib/counselor-booking-option";
import {
  createBookingAttempt,
  type BookingAttempt,
  type BookingCreateOutcome,
} from "@/lib/booking-create";
import { BookingAttemptNotice } from "@/components/booking-attempt-notice";
import { BookingRestrictionNotice } from "@/components/booking-restriction-notice";
import { TarotistReviews } from "@/components/tarotist-reviews";
import { ArrowRight, Loader2 } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  checkConsultBooking,
  submitConsultBooking,
  loadConsultProfile,
  loadConsultTarotists,
  type Tarotist,
} from "@/lib/consult-data";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast-dedupe";
import { saveDisplayNameFn } from "@/lib/profile.functions";
import { validateProfileName } from "@/lib/profile-validation";

export const Route = createFileRoute("/consult")({
  validateSearch: (search: Record<string, unknown>) => parseConsultSearch(search),
  head: () => ({
    meta: [
      { title: "타로 예약 — 다온신타로" },
      {
        name: "description",
        content: "전문 타로 선생님을 선택하고 원하는 날짜와 시간에 1:1 상담을 예약하세요.",
      },
      { property: "og:title", content: "타로 예약 — 전문 타로 선생님 1:1 상담" },
      {
        property: "og:description",
        content: "원하는 타로 선생님과 날짜·시간을 골라 1:1 심층 타로 상담을 예약하세요.",
      },
      { property: "og:type", content: "website" },
      { property: "og:url", content: "https://daon-tarot-guide.lovable.app/consult" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "https://daon-tarot-guide.lovable.app/consult" }],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "Service",
          name: "1:1 타로 상담 예약",
          serviceType: "타로 상담",
          description: "전문 타로 선생님과 날짜·시간을 선택해 진행하는 1:1 심층 타로 상담",
          provider: { "@type": "Organization", name: "다온신타로" },
          areaServed: "KR",
          url: "https://daon-tarot-guide.lovable.app/consult",
        }),
      },
    ],
  }),

  component: () => <ConsultPage />,
});

// Named export so tests (and any future programmatic mounts) don't have to
// reach into TanStack's internal `Route.options.component` shape.
export function ConsultPage(
  props: { initialSelectedDate?: string | null; initialSelectedTarotistId?: string | null } = {},
) {
  const { user, loading, error, retryConnection } = useAuth();
  if (loading)
    return (
      <div className="min-h-screen flex items-center justify-center" role="status">
        예약 정보를 준비하고 있어요.
      </div>
    );
  if (error) return <BookingConnectionFailure retry={retryConnection} />;
  return <ConsultContent key={user?.id ?? "anonymous"} {...props} />;
}
function ConsultContent({
  initialSelectedDate,
  initialSelectedTarotistId,
}: {
  initialSelectedDate?: string | null;
  initialSelectedTarotistId?: string | null;
} = {}) {
  const { user } = useAuth();
  const active = useRef(true);
  const bookingInFlight = useRef(false);
  const callSaveName = useServerFn(saveDisplayNameFn);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const navigate = useNavigate();
  const routeSearch = parseConsultSearch(
    Route.useSearch(),
    typeof window !== "undefined" && window.location.pathname === "/consult"
      ? window.location.search
      : undefined,
  );
  const { tarotistId: prefillTarotistId, date: prefillDate, time: prefillTime } = routeSearch;
  const prefillPartySize = routeSearch.partySize;
  // 마지막으로 선택한 상담사 ID — 로그인한 사용자별로 분리 저장해
  // 다른 계정에서 자동 선택이 섞이지 않게 한다. 비로그인 사용자는
  // 게스트 키를 사용한다.
  const LAST_TAROTIST_KEY_PREFIX = "daon:lastTarotistId:";
  const LEGACY_LAST_TAROTIST_KEY = "daon:lastTarotistId";
  const lastTarotistKey = `${LAST_TAROTIST_KEY_PREFIX}${user?.id ?? "guest"}`;
  const readLastTarotistId = (): string | null => {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(lastTarotistKey);
    } catch {
      return null;
    }
  };
  // URL의 prefill이 우선, 없으면 (현재 계정의) 로컬 저장값을 사용
  const effectivePrefillId =
    prefillTarotistId ?? initialSelectedTarotistId ?? readLastTarotistId() ?? null;

  // 과거 버전에서 계정 구분 없이 저장됐던 레거시 키를 정리한다.
  // (계정 간 자동 선택 누설을 방지)
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(LEGACY_LAST_TAROTIST_KEY);
    } catch {
      // 무시
    }
  }, []);

  const [tarotists, setTarotists] = useState<Tarotist[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [offerError, setOfferError] = useState(false);
  const [selected, setSelected] = useState<string | null>(initialSelectedTarotistId ?? null);
  // 스크린리더용 포커스/선택 안내 메시지 (aria-live polite)
  const [tarotistAnnouncement, setTarotistAnnouncement] = useState("");
  // 카드 DOM 참조 — 자동 선택된 상담사로 스크롤/포커스 이동
  const tarotistCardRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  // 자동 스크롤은 prefill 진입 시 1회만 수행
  const didAutoFocusRef = useRef(false);
  const calendar = useConsultCalendar(initialSelectedDate ?? prefillDate, prefillTime);
  const { selectedDate, selectedTime, restore } = calendar;
  const [partySize, setPartySize] = useState<ConsultPartySize>(routeSearch.partySize ?? 1);
  const [offerRevision, refreshOffers] = useState(0);
  const [pendingAttempt, setPendingAttempt] = useState<BookingAttempt | null>(null);
  const [attemptNotice, setAttemptNotice] = useState<{ message: string; retry: boolean } | null>(
    null,
  );
  const publicSelection: ConsultSearch = {
    ...routeSearch,
    tarotistId: selected ?? undefined,
    date: selectedDate ?? undefined,
    time: selectedTime ?? undefined,
    partySize,
  };
  const returnTo = consultReturn(publicSelection);
  const routeKey = consultReturn(routeSearch);
  const lastRouteKey = useRef(routeKey);
  const lastRouteDate = useRef(prefillDate);
  useEffect(() => {
    if (lastRouteKey.current === routeKey) return;
    lastRouteKey.current = routeKey;
    if (bookingInFlight.current || pendingAttempt) return;
    restore(prefillDate, prefillTime, prefillDate !== lastRouteDate.current);
    lastRouteDate.current = prefillDate;
    setPartySize(prefillPartySize ?? 1);
    setSelected(prefillTarotistId ?? null);
  }, [
    routeKey,
    pendingAttempt,
    prefillPartySize,
    prefillTarotistId,
    prefillDate,
    prefillTime,
    restore,
  ]);
  const retainSelection = (patch: Partial<ConsultSearch>) => {
    const next = parseConsultSearch({ ...publicSelection, ...patch });
    void navigate({ to: "/consult", search: next, replace: true, resetScroll: false });
  };
  const [memo, setMemo] = useState("");
  const [name, setName] = useState("");
  const savedName = useRef("");
  const nameEdited = useRef(false);
  const profileUserId = user?.id;
  useEffect(() => {
    if (!profileUserId) return;
    let current = true;
    void loadConsultProfile(profileUserId).then(({ data }) => {
      if (current && active.current && data?.display_name) {
        savedName.current = data.display_name.trim();
        if (!nameEdited.current) setName(data.display_name);
      }
    });
    return () => {
      current = false;
    };
  }, [profileUserId]);
  const [submitting, setSubmitting] = useState(false);
  const [restrictedTarotist, setRestrictedTarotist] = useState<string | null>(null);
  const schedule = useConsultSchedule(selected, calendar);
  const { selectedSlotReady, checkingSchedule, scheduleError } = schedule;

  useEffect(() => {
    let current = true;
    const fetchTarotists = async () => {
      setLoadingList(true);
      setOfferError(false);
      const { data: list, error } = await loadConsultTarotists();
      if (!current || !active.current) return;
      if (error) {
        setTarotists([]);
        setOfferError(true);
        toast.error("타로 선생님 정보를 불러오지 못했어요");
      } else {
        // 결제 실패/취소 후 '새로 예약하기'로 돌아왔거나, 이전 방문에서 선택했던
        // 상담사가 로컬에 보존돼 있으면 리스트 맨 앞으로 끌어올리고 자동 선택한다.
        if (effectivePrefillId && list.some((t) => t.id === effectivePrefillId)) {
          const pinned = list.find((t) => t.id === effectivePrefillId)!;
          const rest = list.filter((t) => t.id !== effectivePrefillId);
          setTarotists([pinned, ...rest]);
          setSelected(effectivePrefillId);
        } else {
          setTarotists(list);
        }
      }
      setLoadingList(false);
    };
    fetchTarotists();
    return () => {
      current = false;
    };
  }, [effectivePrefillId, offerRevision]);

  // 사용자가 상담사를 선택할 때마다 로컬에 저장 (다음 방문 자동 선택)
  useEffect(() => {
    if (typeof window === "undefined" || !selected) return;
    try {
      window.localStorage.setItem(lastTarotistKey, selected);
    } catch {
      // 스토리지 접근 실패는 무시 (시크릿 모드 등)
    }
  }, [selected, lastTarotistKey]);

  // 자동 선택된 카드로 스크롤·포커스 이동 + aria-live 안내
  const focusTarotistCard = useCallback(
    (id: string) => {
      const node = tarotistCardRefs.current[id];
      if (!node) return;
      const behavior: ScrollBehavior = window.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches
        ? "auto"
        : "smooth";
      requestAnimationFrame(() => {
        node.scrollIntoView({ behavior, block: "center" });
        node.focus({ preventScroll: true });
        const t = tarotists.find((x) => x.id === id);
        if (t) {
          setTarotistAnnouncement(`${t.name} 타로 선생님이 자동으로 선택되어 포커스가 이동했어요.`);
        }
      });
    },
    [tarotists],
  );

  // '선택 초기화' — 범위에 따라 현재 계정만 또는 게스트 포함 전체를 정리한다.
  const resetLastTarotist = (scope: "current" | "all") => {
    if (typeof window !== "undefined") {
      try {
        if (scope === "current") {
          window.localStorage.removeItem(lastTarotistKey);
        } else {
          // 게스트 포함, 저장된 모든 계정의 마지막 상담사 키를 제거
          const keysToRemove: string[] = [LEGACY_LAST_TAROTIST_KEY];
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && k.startsWith(LAST_TAROTIST_KEY_PREFIX)) keysToRemove.push(k);
          }
          for (const k of keysToRemove) window.localStorage.removeItem(k);
        }
      } catch {
        // 무시
      }
    }
    didAutoFocusRef.current = false;
    // URL의 prefillTarotistId가 여전히 있다면 그대로 자동 재선택해 준다.
    // (로컬 저장값만 비웠을 뿐, URL 우선순위는 유지)
    if (prefillTarotistId && tarotists.some((t) => t.id === prefillTarotistId)) {
      setSelected(prefillTarotistId);
      focusTarotistCard(prefillTarotistId);
      toast.success(
        scope === "current"
          ? "현재 계정의 자동 선택을 초기화했어요 (URL 지정 타로 선생님 재적용)"
          : "전체 자동 선택을 초기화했어요 (URL 지정 타로 선생님 재적용)",
      );
    } else {
      setSelected(null);
      setTarotistAnnouncement(
        "타로 선생님 자동 선택을 해제했어요. 타로 선생님을 직접 선택해 주세요.",
      );
      toast.success(
        scope === "current"
          ? "현재 계정의 자동 선택을 초기화했어요"
          : "전체 자동 선택을 초기화했어요",
      );
    }
  };

  // 자동 선택된 카드로 스크롤 + 포커스 이동 (리스트 렌더 후 1회)
  useEffect(() => {
    if (didAutoFocusRef.current) return;
    if (!effectivePrefillId || loadingList) return;
    const node = tarotistCardRefs.current[effectivePrefillId];
    if (!node) return;
    didAutoFocusRef.current = true;
    focusTarotistCard(effectivePrefillId);
  }, [effectivePrefillId, loadingList, focusTarotistCard]);

  const selectedTarotist = tarotists.find((t) => t.id === selected);
  const offer = readBookingOffer(selectedTarotist?.booking_offer);
  const validParty = typeof partySize === "number" && offer.partySizes.includes(partySize);
  const totalPrice = validParty
    ? estimateBookingPrice(selectedTarotist?.price_30min, partySize)
    : null;

  const currentStep = !selectedTarotist ? 0 : !validParty || !selectedSlotReady ? 1 : 2;

  const acceptOutcome = (outcome: BookingCreateOutcome) => {
    if (!active.current) return;
    if (outcome.kind === "created" || outcome.kind === "existing") {
      setPendingAttempt(null);
      setAttemptNotice(null);
      if (outcome.priceChanged)
        toast.info(`저장된 예약 금액은 ${outcome.booking.price.toLocaleString()}원입니다.`);
      toast.success(
        outcome.kind === "created"
          ? "예약이 접수되었습니다. 입금 안내를 확인해주세요."
          : "저장된 예약을 확인했습니다.",
      );
      void navigate({ to: "/checkout", search: { bookingId: outcome.booking.id } });
    } else if (outcome.kind === "rejected") {
      setPendingAttempt(null);
      setAttemptNotice(null);
      if (outcome.reason === "restricted") setRestrictedTarotist(selected);
      if (outcome.reason === "option") {
        setTarotists([]);
        refreshOffers((value) => value + 1);
      }
      toast.error(outcome.message);
    } else if (outcome.kind === "unknown" || outcome.kind === "mismatch") {
      setAttemptNotice({ message: outcome.message, retry: outcome.kind === "unknown" });
    }
  };
  const checkAttempt = async (retry = false) => {
    if (!pendingAttempt || bookingInFlight.current) return;
    bookingInFlight.current = true;
    setSubmitting(true);
    try {
      acceptOutcome(await checkConsultBooking(pendingAttempt, user?.id, retry));
    } finally {
      bookingInFlight.current = false;
      if (active.current) setSubmitting(false);
    }
  };

  const handleBooking = async () => {
    if (bookingInFlight.current || pendingAttempt) return;
    if (!user) {
      navigate({
        to: "/login",
        search: { redirectTo: returnTo },
      });
      return;
    }
    if (!selectedTarotist || !selectedDate || !selectedTime) return;
    if (totalPrice === null || partySize === "invalid") {
      toast.error("상담 인원과 금액을 확인해 주세요.");
      return;
    }
    if (!schedule.canSubmit()) {
      toast.error("선택한 시간을 다시 확인해주세요");
      return;
    }

    const trimmedName = name.trim();
    if (trimmedName) {
      const nameError = validateProfileName(trimmedName);
      if (nameError) {
        toast.error(nameError);
        return;
      }
    }
    bookingInFlight.current = true;
    setSubmitting(true);
    // The optional name is the customer's own profile name, reused by checkout.
    // A failed name save must not silently create a booking with discarded input.
    try {
      if (trimmedName && trimmedName !== savedName.current)
        await callSaveName({ data: { displayName: trimmedName } });
      if (!active.current) return;
      if (trimmedName) savedName.current = trimmedName;
      const attempt = createBookingAttempt({
        actorId: user.id,
        counselorId: selectedTarotist.id,
        optionId: offer.id,
        date: selectedDate,
        time: selectedTime,
        partySize,
        quotedPrice: totalPrice,
        memo,
      });
      setPendingAttempt(attempt);
      acceptOutcome(await submitConsultBooking(attempt, user.id));
    } catch {
      if (active.current)
        toast.error("예약 정보를 저장하지 못했습니다. 입력 내용을 확인해 주세요.");
    } finally {
      bookingInFlight.current = false;
      if (active.current) setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />

      <main className="flex-1 container mx-auto px-4 py-12">
        {restrictedTarotist && restrictedTarotist === selected && <BookingRestrictionNotice />}
        <div className="mb-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="font-display text-3xl font-semibold">예약 상담</h1>
            {!pendingAttempt && !submitting && (
              <Link
                to="/instant"
                search={selected ? { counselorId: selected } : {}}
                className="inline-flex min-h-11 items-center text-sm text-gold"
              >
                {selectedTarotist
                  ? selectedTarotist.name + " 선생님 실시간 접수 확인"
                  : "실시간 상담"}
              </Link>
            )}
          </div>
          <ol
            aria-label="예약 단계"
            className="grid grid-cols-3 gap-1 rounded-xl bg-card p-1 text-sm"
          >
            {[
              { label: "선생님 선택", target: "consult-teacher", ready: true },
              { label: "인원·시간", target: "consult-party-heading", ready: !!selectedTarotist },
              {
                label: "내용 확인",
                target: "consult-details",
                ready: !!selectedTime && !!selectedDate && !!selected,
              },
            ].map(({ label, target, ready }, i) => (
              <li key={target} aria-current={currentStep === i ? "step" : undefined}>
                <button
                  type="button"
                  className={`min-h-11 w-full rounded-lg px-1 text-xs sm:text-sm ${currentStep === i ? "bg-gold/15 font-semibold text-gold underline underline-offset-4" : "enabled:hover:bg-accent disabled:text-muted-foreground"}`}
                  disabled={!ready || submitting || !!pendingAttempt}
                  onClick={() => {
                    const heading = document.getElementById(target);
                    heading?.focus({ preventScroll: true });
                    heading?.scrollIntoView?.({ block: "start" });
                  }}
                >
                  {i + 1} {label}
                </button>
              </li>
            ))}
          </ol>
        </div>

        {attemptNotice && (
          <BookingAttemptNotice
            message={attemptNotice.message}
            busy={submitting}
            onCheck={() => void checkAttempt()}
            onRetry={attemptNotice.retry ? () => void checkAttempt(true) : undefined}
          />
        )}
        <fieldset disabled={submitting || !!pendingAttempt} className="min-w-0">
          {/* Step 1: 타로 선생님 */}
          <section className="mb-12">
            {/* 스크린리더 전용 라이브 리전 — 자동 선택/포커스 이동 안내 */}
            <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
              {tarotistAnnouncement}
            </div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2
                id="consult-teacher"
                tabIndex={-1}
                className="font-display text-xl font-semibold flex items-center gap-2"
              >
                <span className="w-7 h-7 rounded-full bg-gold-gradient text-gold-foreground text-sm flex items-center justify-center font-semibold">
                  1
                </span>
                타로 선생님 선택
              </h2>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="마지막 타로 선생님 자동 선택 초기화"
                  >
                    선택 초기화
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>초기화 범위</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => resetLastTarotist("current")}>
                    현재 계정만
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => resetLastTarotist("all")}>
                    전체(게스트 포함)
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {offerError && (
              <div role="alert" className="space-y-3">
                <p>선생님 목록을 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.</p>
                <Button variant="outline" onClick={() => refreshOffers((value) => value + 1)}>
                  예약 옵션 다시 불러오기
                </Button>
              </div>
            )}
            {loadingList ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {!offerError && tarotists.length === 0 && (
                  <div className="col-span-full space-y-3 rounded-2xl border p-5">
                    <p role="status">지금 예약을 받는 선생님이 없어요.</p>
                    <Button variant="outlineGold" asChild>
                      <Link to="/instant">실시간 접수 확인</Link>
                    </Button>
                  </div>
                )}
                {tarotists.map((t) => (
                  <button
                    key={t.id}
                    ref={(el) => {
                      tarotistCardRefs.current[t.id] = el;
                    }}
                    onClick={() => {
                      setSelected(t.id);
                      retainSelection({ tarotistId: t.id });
                    }}
                    aria-pressed={selected === t.id}
                    aria-label={`${t.name} 타로 선생님 선택 — ${t.title}, ${bookingOfferLabel(t.price_30min, t.booking_offer)}`}
                    className={`min-w-0 w-full text-left rounded-2xl border bg-card/40 backdrop-blur-sm p-5 transition-all ${
                      selected === t.id
                        ? "border-gold shadow-glow"
                        : "border-gold/15 hover:border-gold/40"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-3 mb-3">
                      <div className="w-14 h-14 rounded-full bg-gold-gradient flex items-center justify-center font-display text-xl font-semibold text-gold-foreground">
                        {t.name[0]}
                      </div>
                      <div className="flex-1 min-w-0 basis-32">
                        <h3 className="font-display text-lg font-semibold [overflow-wrap:anywhere]">
                          {t.name}
                        </h3>
                        <p className="text-xs text-muted-foreground truncate">{t.title}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 mb-3">
                      <span className="text-xs px-2 py-0.5 rounded-md bg-mystic/20 border border-mystic/30">
                        {t.specialty}
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded-md bg-secondary border border-border">
                        경력 {t.years}년
                      </span>
                    </div>
                    <p className="flex flex-wrap justify-between gap-1 text-sm text-gold font-medium">
                      {bookingOfferLabel(t.price_30min, t.booking_offer)}
                      {selected === t.id && <span aria-hidden="true">✓ 선택됨</span>}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </section>

          {selectedTarotist && (
            <section className="mb-8 space-y-3" aria-labelledby="consult-party-heading">
              <h2 id="consult-party-heading" tabIndex={-1} className="text-xl font-semibold">
                상담 인원
              </h2>
              <div className="flex flex-wrap gap-2" role="group" aria-label="상담 인원">
                {offer.partySizes.map((count) => (
                  <Button
                    key={count}
                    type="button"
                    variant={partySize === count ? "default" : "outline"}
                    aria-pressed={partySize === count}
                    onClick={() => {
                      setPartySize(count);
                      retainSelection({ partySize: count });
                    }}
                  >
                    {count}명
                  </Button>
                ))}
              </div>
              {!offer.partySizes.length && <p role="status">현재 예약을 접수하지 않습니다.</p>}
              {!validParty && offer.partySizes.length > 0 && (
                <p role="alert" className="text-sm text-destructive">
                  상담 인원을 다시 선택해 주세요.
                </p>
              )}
              <p className="text-sm" aria-live="polite">
                {BOOKING_DURATION_MIN}분 ·{" "}
                {totalPrice === null ? "금액 확인 필요" : `${totalPrice.toLocaleString()}원`}
              </p>
              {selected && (
                <div className="flex flex-wrap gap-x-5">
                  <a
                    href={consultProfileReturn(publicSelection)}
                    className="inline-flex min-h-11 items-center underline"
                  >
                    선생님 상세
                  </a>
                  <Link
                    to="/messages"
                    search={{ counselorId: selected }}
                    className="inline-flex min-h-11 items-center text-gold underline"
                  >
                    예약 전 문의 채팅
                  </Link>
                </div>
              )}
            </section>
          )}
          {/* Step 2: 날짜/시간 */}
          {selectedTarotist && (
            <div className="mb-8">
              <TarotistReviews tarotistId={selectedTarotist.id} />
            </div>
          )}
          {selected && <ConsultSchedule schedule={schedule} retainSelection={retainSelection} />}

          {/* Step 3: 정보 입력 */}
          {user && selected && selectedDate && selectedTime && (
            <section className="mb-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
              <h2
                id="consult-details"
                tabIndex={-1}
                className="font-display text-xl font-semibold mb-4 flex items-center gap-2"
              >
                <span className="w-7 h-7 rounded-full bg-gold-gradient text-gold-foreground text-sm flex items-center justify-center font-semibold">
                  3
                </span>
                상담 정보
              </h2>
              <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-5 space-y-4">
                <div>
                  <label htmlFor="consult-name" className="block text-sm text-gold mb-2">
                    이름 (선택)
                  </label>
                  <Input
                    id="consult-name"
                    autoComplete="name"
                    aria-describedby="consult-name-hint"
                    value={name}
                    onChange={(e) => {
                      nameEdited.current = true;
                      setName(e.target.value);
                    }}
                    placeholder="홍길동"
                    className="bg-input/50 border-gold/20"
                    maxLength={30}
                  />
                  <p id="consult-name-hint" className="mt-2 text-xs text-muted-foreground">
                    입력한 이름은 내 프로필에 저장되어 입금 안내에서 다시 확인할 수 있습니다.
                  </p>
                </div>
                <div>
                  <label htmlFor="consult-memo" className="block text-sm text-gold mb-2">
                    상담받고 싶은 내용
                  </label>
                  <Textarea
                    id="consult-memo"
                    aria-describedby="consult-memo-hint"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value)}
                    rows={4}
                    maxLength={1000}
                    placeholder="구체적인 상황을 알려주실수록 정확한 상담이 가능합니다."
                    className="bg-input/50 border-gold/20 resize-y"
                  />
                  <p
                    id="consult-memo-hint"
                    className="mt-2 flex justify-between text-xs text-muted-foreground"
                  >
                    <span>선택 입력</span>
                    <span>{memo.length} / 1,000자</span>
                  </p>
                </div>
              </div>
            </section>
          )}

          {/* 요약 + CTA */}
          {selected && selectedDate && selectedTime && (
            <div className="mb-6 md:mb-0 md:sticky md:bottom-4 z-30 animate-in fade-in slide-in-from-bottom-4 duration-500">
              <div className="rounded-2xl border border-gold/40 bg-background/90 backdrop-blur-xl p-5 shadow-mystic">
                {!user && (
                  <h2 id="consult-details" tabIndex={-1} className="mb-3 text-lg font-semibold">
                    3 예약 내용 확인
                  </h2>
                )}
                <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
                  <div className="text-sm">
                    <p className="text-muted-foreground text-xs mb-1">
                      예약 정보 · {BOOKING_DURATION_MIN}분 ·{" "}
                      {validParty ? `${partySize}명` : "인원 확인 필요"}
                    </p>
                    <p className="font-medium [overflow-wrap:anywhere]">
                      {selectedTarotist?.name} ·{" "}
                      {format(new Date(selectedDate + "T12:00:00"), "yyyy년 M/d")} {selectedTime}{" "}
                      (한국 시간)
                    </p>
                  </div>
                  <p className="font-display text-xl font-semibold text-gold">
                    {totalPrice === null ? "금액 확인 필요" : `${totalPrice.toLocaleString()}원`}
                  </p>
                </div>
                {checkingSchedule && (
                  <p className="mb-3 text-sm" role="status">
                    선택한 시간을 확인 중이에요.
                  </p>
                )}
                {!checkingSchedule && scheduleError && (
                  <p className="mb-3 text-sm" role="status">
                    시간표를 불러오지 못했어요. 위의 날짜와 시간에서 다시 확인해 주세요.
                  </p>
                )}
                {!checkingSchedule && !scheduleError && !selectedSlotReady && (
                  <p role="status" className="mb-3 text-sm text-destructive">
                    선택한 시간은 예약할 수 없습니다. 다른 시간을 선택해 주세요.
                  </p>
                )}
                <p id="consult-next" className="mb-3 text-sm text-muted-foreground">
                  {user
                    ? "접수하면 입금 안내로 이동해요. 지금 결제되지는 않아요."
                    : "로그인 후 선택한 조건으로 돌아와요. 상담 내용을 입력하고 접수해 주세요."}
                </p>
                <Button
                  variant="hero"
                  size="lg"
                  className="w-full h-auto min-h-12 px-4 py-3"
                  aria-describedby="consult-next"
                  aria-busy={submitting}
                  onClick={handleBooking}
                  disabled={
                    submitting || !!pendingAttempt || !selectedSlotReady || totalPrice === null
                  }
                >
                  {submitting ? (
                    <>
                      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                      예약 확인 중…
                    </>
                  ) : (
                    <>
                      {user ? "예약 접수하기" : "로그인 후 예약 접수하기"}{" "}
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}
        </fieldset>
      </main>

      <SiteFooter />
    </div>
  );
}
