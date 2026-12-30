import { CounselorTrialEntry } from "@/components/reserve/counselor-trial-entry";
import { useEffect, useRef, useState } from "react";
import { defaultStringifySearch } from "@tanstack/router-core";
import { InquiryPurposeLauncher } from "@/components/inquiry-purpose-choice";
import { CounselorCouponOffers } from "@/components/counselor-coupons";
import { CounselorReviewStyles } from "@/components/counselor-review-styles";
import { CounselorSubscriptionActions } from "@/components/counselor-subscriptions";
import { CatalogVacationSummary } from "@/components/catalog-vacation";
import {
  createFileRoute,
  Link,
  useRouterState,
  type SearchSchemaInput,
} from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { CatalogFailure } from "@/components/catalog-ui";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import { TarotistReviews } from "@/components/tarotist-reviews";
import { CounselorPublicExtensions } from "@/components/counselor-extensions";
import { CounselorNewsPreview } from "@/components/counselor-news-preview";
import { useAuth } from "@/lib/auth";
import { activeTicket, syncDesk, type Snapshot } from "@/lib/instant-consult";
import {
  getCounselorProfileFn,
  getMyCounselorLibraryFn,
  recordCounselorViewFn,
  setCounselorFavoriteFn,
} from "@/lib/catalog.functions";
import { CATALOG_FIELDS, CATALOG_METHODS, type CounselorProfile } from "@/lib/catalog.types";
import {
  presenceLabel,
  safeCounselorPhoto,
  homeRankingKind,
  homeRankingAnchor,
  type HomeRankingKind,
} from "@/lib/community-types";
import { announceCommunityChange, useCommunityLoad } from "@/lib/use-community-load";
import { useCatalogVacationLoad } from "@/lib/use-catalog-vacation-load";
import { focusVacationSection } from "@/lib/catalog-vacation-navigation";
import { counselorSearchGroup, searchCounselorReturn } from "@/lib/unified-search";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { trialPassSearch } from "@/lib/benefits";
import { normalizeDiscoverySearch } from "@/lib/catalog-discovery-state";
import {
  consultProfileReturn,
  parseConsultSearch,
  type ConsultSearch,
} from "@/lib/consult-navigation";
import { SampleReplies } from "@/components/voice-samples";
import { CounselorExternalLinks } from "@/components/counselor-link-report";
import {
  parseCatalogLinkReportSearch,
  type CatalogLinkReportSearch,
} from "@/lib/catalog-link-navigation";

export const Route = createFileRoute("/counselors/$tarotistId")({
  validateSearch: (
    raw: Record<string, unknown> & SearchSchemaInput,
  ): {
    searchGroup?: "all" | "counselors";
    homeRank?: HomeRankingKind;
    origin?: "passes";
  } & CatalogLinkReportSearch &
    Pick<ConsultSearch, "partySize" | "date" | "time"> => {
    const selection = parseConsultSearch(raw);
    return {
      searchGroup: counselorSearchGroup(raw.searchGroup),
      homeRank: homeRankingKind(raw.homeRank),
      ...(raw.origin === "passes" && { origin: "passes" as const }),
      ...parseCatalogLinkReportSearch(raw),
      partySize: selection.partySize,
      date: selection.date,
      time: selection.time,
    };
  },
  head: () => ({ meta: [{ title: "선생님 소개 | 다온신타로" }] }),
  component: () => <CounselorDetailPage />,
});

export function CounselorDetailPage() {
  const { tarotistId } = Route.useParams();
  const search = Route.useSearch();
  const fromPasses = search.origin === "passes";
  const searchReturn = searchCounselorReturn(search);
  const discoveryReturn =
    !search.consulted && normalizeDiscoverySearch(search).discoveryMode !== undefined;
  const homeRank =
    !search.consulted && !searchReturn && !discoveryReturn
      ? homeRankingKind(search.homeRank)
      : undefined;
  const profilePath = `/counselors/${tarotistId}`;
  const consultSearch = parseConsultSearch(
    { ...search, tarotistId },
    typeof window !== "undefined" && window.location.pathname === profilePath
      ? window.location.search
      : undefined,
  );
  const hasCatalogContext =
    !!search.query ||
    !!search.region ||
    !!search.noteSupport ||
    !!search.concern ||
    (search.page ?? 1) !== 1 ||
    (search.sort ?? "name") !== "name" ||
    !!search.online ||
    !!search.today ||
    !!search.coupons ||
    search.field === "tarot" ||
    search.method === "booking";
  const loginReturn = fromPasses
    ? profilePath +
      defaultStringifySearch({ origin: "passes", ...(search.noteSupport && { noteSupport: true }) })
    : consultSearch.partySize !== undefined || consultSearch.date || consultSearch.time
      ? consultProfileReturn(consultSearch)
      : searchReturn || discoveryReturn || homeRank || search.consulted || hasCatalogContext
        ? (resolveLoginRedirect(profilePath + defaultStringifySearch(search)) ?? profilePath)
        : profilePath;
  const { user, loading, error } = useAuth();
  const getProfile = useServerFn(getCounselorProfileFn);
  const result = useCatalogVacationLoad(
    `counselor-profile:${tarotistId}`,
    true,
    () => getProfile({ data: { counselorId: tarotistId } }),
    (data) => [data.vacation],
  );
  const hash = useRouterState({ select: (state) => state.location.hash });
  const vacationArrival = useRef<string | null>(null);
  useEffect(() => {
    if (hash !== "vacation" && hash !== "#vacation") {
      vacationArrival.current = null;
      return;
    }
    if (result.data && vacationArrival.current !== tarotistId && focusVacationSection("vacation"))
      vacationArrival.current = tarotistId;
  }, [hash, tarotistId, result.data]);
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="container mx-auto max-w-4xl flex-1 space-y-8 px-4 py-10">
        {fromPasses ? (
          <Link
            to="/benefits"
            search={trialPassSearch(search.noteSupport)}
            hash={"pass-counselor-" + tarotistId}
            className="text-sm text-gold underline underline-offset-4"
          >
            상담권 대상 목록으로
          </Link>
        ) : searchReturn ? (
          <a
            href={`${searchReturn}#search-counselors-${tarotistId}`}
            className="text-sm text-gold underline underline-offset-4"
          >
            목록으로
          </a>
        ) : discoveryReturn ? (
          <Link
            to="/counselors"
            search={search}
            hash={`discovery-counselor-${tarotistId}`}
            className="text-sm text-gold underline underline-offset-4"
          >
            목록으로
          </Link>
        ) : homeRank ? (
          <Link
            to="/"
            hash={homeRankingAnchor(homeRank, tarotistId)}
            className="text-sm text-gold underline underline-offset-4"
          >
            인기 목록으로
          </Link>
        ) : (
          <Link
            to="/counselors"
            search={search}
            hash={`counselor-${tarotistId}`}
            className="text-sm text-gold underline underline-offset-4"
          >
            선생님 목록
          </Link>
        )}
        {!result.data && <h1 className="font-display text-3xl font-semibold">상담사 소개</h1>}
        {result.loading && <p role="status">선생님 소개를 불러오고 있어요.</p>}
        {result.error && (
          <CatalogFailure
            message="공개된 선생님 소개를 불러오지 못했습니다. 등록 상태를 확인하거나 다시 시도해주세요."
            retry={result.reload}
          />
        )}
        {result.data && (
          <>
            <CounselorProfileContent
              key={result.data.id}
              profile={result.data}
              actorId={!loading && !error ? user?.id : undefined}
              showExternalLinks={false}
              consultSearch={consultSearch}
              returnPath={loginReturn}
              refresh={result.reload}
            />
            {loading ? (
              <p role="status">계정을 확인하고 있어요.</p>
            ) : error ? (
              <CatalogFailure message={error} />
            ) : user ? (
              <CounselorPrivateActions
                key={`${user.id}:${tarotistId}`}
                actorId={user.id}
                counselorId={tarotistId}
              />
            ) : (
              <Button variant="outlineGold" asChild>
                <Link to="/login" search={{ redirectTo: loginReturn }}>
                  로그인하고 찜하기
                </Link>
              </Button>
            )}
            <CounselorReviewStyles
              counselorId={tarotistId}
              profileReturn={profilePath + defaultStringifySearch(search)}
            />
            <section id="reviews" className="scroll-mt-24">
              <TarotistReviews
                tarotistId={tarotistId}
                profileReturn={profilePath + defaultStringifySearch(search)}
              />
            </section>
            <section id="coupons" className="scroll-mt-24">
              <CounselorCouponOffers counselorId={tarotistId} />
            </section>
            <CounselorNewsPreview counselorId={tarotistId} />
            <section id="faq" className="scroll-mt-24">
              <CounselorPublicExtensions counselorId={tarotistId} />
            </section>
          </>
        )}
        <CounselorExternalLinks
          counselorId={tarotistId}
          links={result.data?.blogLinks ?? []}
          ready={!result.loading && !result.error && !!result.data}
          requested={parseCatalogLinkReportSearch(search)}
          reload={result.reload}
        />
      </main>
      <SiteFooter />
    </div>
  );
}

// The public profile reloads on focus and at vacation boundaries. Scope each
// private snapshot to this viewer and teacher, then retire it without polling.
function ProfileConsultationActions({
  actorId,
  profile,
  selection,
}: {
  actorId?: string;
  profile: CounselorProfile;
  selection: ConsultSearch;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const counselorId = profile.id;
  useEffect(() => {
    if (!actorId) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setSnapshot(null);
    }, 30_000);
    void syncDesk(actorId, counselorId, actorId, { action: "list" }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && data.actorId === actorId) setSnapshot(data);
      })
      .catch(() => {
        // An unverified desk is never presented as open or closed.
      });
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [actorId, counselorId]);

  const ticket = snapshot?.items.find(activeTicket);
  const restricted = !!snapshot?.discipline?.activeUntil;
  const sameTeacher = ticket?.counselorId === counselorId;
  const offer = snapshot?.offers.find((row) => row.id === counselorId && row.online);
  const takingRequests =
    !restricted && !!offer?.free && offer.waiting < 20 && profile.vacation?.state !== "active";
  const returning = !!(selection.date || selection.time || selection.partySize !== undefined);
  const instantPrimary = !!(sameTeacher || (!ticket && takingRequests && !returning));
  const price = (
    (sameTeacher ? ticket?.price : null) ??
    offer?.price ??
    profile.price30min
  ).toLocaleString("ko-KR");
  const selectionText = [
    selection.date,
    selection.time,
    typeof selection.partySize === "number" ? selection.partySize + "명" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section
      className="space-y-4 rounded-2xl border border-gold/20 bg-card/40 p-4 sm:p-5"
      aria-label="상담 예약 안내"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm text-muted-foreground">1명 · 30분 기준</span>
        <strong className="text-lg tabular-nums">{price}원</strong>
      </div>
      {selectionText && <p className="text-sm">선택한 예약 조건 · {selectionText}</p>}
      {selection.partySize === "invalid" && (
        <p className="text-sm">예약 화면에서 인원을 다시 선택해 주세요.</p>
      )}
      <div className="grid gap-2 min-[365px]:grid-cols-2">
        <Button variant={instantPrimary ? "outlineGold" : "gold"} asChild>
          <Link to="/consult" search={selection}>
            예약 시간 보기
          </Link>
        </Button>
        {sameTeacher && ticket?.state === "confirmed" && ticket.bookingId ? (
          <Button variant="gold" asChild>
            <Link to="/consult-room/$bookingId" params={{ bookingId: ticket.bookingId }}>
              상담방 입장
            </Link>
          </Button>
        ) : sameTeacher && ticket?.state === "pending_payment" && ticket.bookingId ? (
          <Button variant="gold" asChild>
            <Link to="/payments/checkout" search={{ bookingId: ticket.bookingId }}>
              {ticket.flaggedAt
                ? "입금 내역 확인 필요"
                : ticket.reportedAt
                  ? "입금 확인 중"
                  : "입금 안내 · 보고"}
            </Link>
          </Button>
        ) : ticket ? (
          <Button variant={instantPrimary ? "gold" : "outlineGold"} asChild>
            <Link to="/instant">{sameTeacher ? "내 대기 순서 보기" : "내 실시간 신청 보기"}</Link>
          </Button>
        ) : restricted ? (
          <Button variant="outline" asChild>
            <Link to="/instant" search={{ counselorId }}>
              신청 제한 안내
            </Link>
          </Button>
        ) : takingRequests || (!snapshot && profile.vacation?.state !== "active") ? (
          <Button variant={instantPrimary ? "gold" : "outlineGold"} asChild>
            <Link to="/instant" search={{ counselorId }}>
              {takingRequests ? "실시간 상담 신청" : "실시간 접수 확인"}
            </Link>
          </Button>
        ) : (
          <Button variant="outline" asChild>
            <Link to="/instant">다른 선생님 보기</Link>
          </Button>
        )}
      </div>
      {ticket && !sameTeacher ? (
        <p className="text-sm text-muted-foreground">다른 선생님께 신청한 실시간 상담이 있어요.</p>
      ) : !ticket && restricted ? (
        <p className="text-sm text-muted-foreground">
          새 실시간 신청이 일시 제한됐어요. 예약 상담은 이용할 수 있어요.
        </p>
      ) : !ticket && (snapshot || profile.vacation?.state === "active") ? (
        <p className="text-sm text-muted-foreground">
          {takingRequests
            ? "실시간 접수 중 · 대기 " + offer.waiting + "명"
            : "지금은 이 선생님께 실시간 상담을 신청할 수 없어요."}
        </p>
      ) : null}
      <CounselorTrialEntry counselorId={counselorId} selection={selection} />
      <div className="space-y-2 border-t border-gold/15 pt-4">
        <h2 className="font-medium">예약 전에도 선생님께 물어보세요</h2>
        <InquiryPurposeLauncher counselorId={counselorId} />
      </div>
    </section>
  );
}

export function CounselorProfileContent({
  actorId,
  profile,
  showExternalLinks = true,
  consultSearch,
  returnPath,
  refresh,
}: {
  actorId?: string;
  profile: CounselorProfile;
  showExternalLinks?: boolean;
  consultSearch?: ConsultSearch;
  returnPath?: string;
  refresh?: () => void;
}) {
  const [copyMessage, setCopyMessage] = useState("");
  const alive = useCatalogAlive();
  const photo = safeCounselorPhoto(profile.photoUrl);
  const copyLink = async () => {
    try {
      const url = new URL(`/counselors/${encodeURIComponent(profile.id)}`, window.location.origin);
      await navigator.clipboard.writeText(url.href);
      if (alive.current) setCopyMessage("소개 링크를 복사했습니다.");
    } catch {
      if (alive.current)
        setCopyMessage("링크를 복사하지 못했어요. 브라우저 주소창의 주소를 복사해주세요.");
    }
  };
  return (
    <article className="space-y-6">
      <header className="flex flex-wrap items-start gap-5">
        {photo && (
          <img
            src={photo}
            alt={`${profile.name} 선생님`}
            referrerPolicy="no-referrer"
            className="h-24 w-24 shrink-0 rounded-2xl object-cover"
          />
        )}
        <div className="min-w-0 flex-1 space-y-3">
          <h1 className="break-words font-display text-3xl font-semibold">{profile.name} 선생님</h1>
          <p className="break-words text-muted-foreground">{profile.title || profile.specialty}</p>
          <p className="text-sm">
            {presenceLabel[profile.presence]}
            {profile.todayAvailable && " · 오늘 예약 가능한 시간 있음"}
          </p>
          {profile.noteSupport === true && <p className="text-sm">상담노트 지원</p>}
        </div>
        <Button variant="outlineGold" size="sm" onClick={() => void copyLink()}>
          링크 복사
        </Button>
      </header>
      <ProfileConsultationActions
        key={`${actorId ?? "guest"}:${profile.id}`}
        actorId={actorId}
        profile={profile}
        selection={parseConsultSearch({ ...consultSearch, tarotistId: profile.id })}
      />
      <section
        id="vacation"
        tabIndex={-1}
        aria-label="휴가 일정"
        className="min-w-0 scroll-mt-24 space-y-3"
      >
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">휴가 일정</h2>
          {refresh && (
            <Button variant="outline" size="sm" onClick={refresh}>
              일정 새로고침
            </Button>
          )}
        </div>
        <CatalogVacationSummary vacation={profile.vacation} showNone>
          <a
            href="#interest-alerts"
            className="inline-block underline underline-offset-4"
            onClick={(event) => {
              if (
                event.button === 0 &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey &&
                focusVacationSection("interest-alerts")
              )
                event.preventDefault();
            }}
          >
            복귀 알림 보기
          </a>
        </CatalogVacationSummary>
        <p className="text-xs text-muted-foreground">
          복귀 예정 시각과 예약 가능한 시간은 다를 수 있어요. 예약 화면에서 확인해 주세요.
        </p>
      </section>
      <CounselorSubscriptionActions
        counselorId={profile.id}
        returnPath={returnPath}
        id="interest-alerts"
        hideReturnEvents
      />
      <nav aria-label="상담사 상세 메뉴" className="flex flex-wrap gap-4 border-b text-sm">
        <a className="py-3" href="#about">
          소개
        </a>
        <a className="py-3" href="#reviews">
          후기
        </a>
        <a className="py-3" href="#news">
          소식
        </a>
        <a className="py-3" href="#faq">
          FAQ
        </a>
        <Link className="py-3 sm:ml-auto" to="/support">
          고객센터
        </Link>
      </nav>
      {copyMessage && (
        <p role="status" className="text-sm">
          {copyMessage}
        </p>
      )}
      <dl className="grid gap-4 rounded-2xl border border-gold/20 bg-card/40 p-5 sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">상담 분야</dt>
          <dd>
            {CATALOG_FIELDS.filter((item) => profile.fields.includes(item.value))
              .map((item) => item.label)
              .join(" · ") || "등록 정보 없음"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">예약 유형</dt>
          <dd>
            {CATALOG_METHODS.filter((item) => profile.methods.includes(item.value))
              .map((item) => item.label)
              .join(" · ") || "등록 정보 없음"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">공개 활동 지역</dt>
          <dd className="break-words">{profile.region || "미등록"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">공개 후기</dt>
          <dd>
            {profile.averageRating === null
              ? "등록된 후기 없음"
              : `평균 ${Number(profile.averageRating).toFixed(1)} / 5 · ${profile.reviewCount}개`}
          </dd>
        </div>
      </dl>
      <section id="about" className="space-y-3 scroll-mt-24">
        <h2 className="font-display text-xl font-semibold">상담사 소개</h2>
        <details open className="rounded-xl border p-4">
          <summary className="cursor-pointer font-medium">소개 펼치기·접기</summary>
          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
            {profile.introduction || "아직 상세 소개가 등록되지 않았습니다."}
          </p>
        </details>
        {profile.venueNote && (
          <section aria-label="방문 장소 안내" className="space-y-1 rounded-xl border p-4">
            <h3 className="font-semibold">방문 장소 안내</h3>
            <p className="break-words text-sm">{profile.venueNote}</p>
          </section>
        )}
        {profile.concernTags.length > 0 && (
          <p className="break-words text-sm">등록된 고민 주제: {profile.concernTags.join(" · ")}</p>
        )}
        {profile.styleTags.length > 0 && (
          <p className="break-words text-sm">등록된 상담 스타일: {profile.styleTags.join(" · ")}</p>
        )}
      </section>
      <SampleReplies selected={[profile]} />
      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold">소개 사례</h2>
        <p className="text-xs text-muted-foreground">상담사가 공개 소개에 등록한 사례입니다.</p>
        {profile.cases.length ? (
          profile.cases.map((item, index) => (
            <details key={index} className="rounded-xl border p-4">
              <summary className="cursor-pointer break-words font-medium">{item.title}</summary>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
                {item.body}
              </p>
            </details>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">등록된 소개 사례가 없습니다.</p>
        )}
      </section>
      {showExternalLinks && (
        <CounselorExternalLinks counselorId={profile.id} links={profile.blogLinks} />
      )}
    </article>
  );
}

export function CounselorPrivateActions({
  actorId,
  counselorId,
}: {
  actorId: string;
  counselorId: string;
}) {
  const getLibrary = useServerFn(getMyCounselorLibraryFn);
  const favorite = useServerFn(setCounselorFavoriteFn);
  const recordView = useServerFn(recordCounselorViewFn);
  const library = useCommunityLoad(`catalog-detail-library:${actorId}`, true, () => getLibrary());
  const alive = useCatalogAlive();
  const recorded = useRef(false);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [viewError, setViewError] = useState(false);
  useEffect(() => {
    if (recorded.current) return;
    recorded.current = true;
    void recordView({ data: { counselorId } })
      .then((saved) => {
        if (alive.current && saved.actorId !== actorId) setViewError(true);
      })
      .catch(() => {
        if (alive.current) setViewError(true);
      });
  }, [actorId, counselorId, recordView, alive]);
  const valid = library.data?.actorId === actorId;
  const isFavorite = valid && library.data!.favorites.some((item) => item.id === counselorId);
  const toggle = async () => {
    if (lock.current || !valid) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await favorite({ data: { counselorId, favorite: !isFavorite } });
      if (!alive.current) return;
      if (saved.actorId !== actorId) throw new Error("account_changed");
      announceCommunityChange();
    } catch {
      if (alive.current) setError("찜 목록을 변경하지 못했어요. 다시 시도해주세요.");
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return (
    <section className="space-y-3" aria-label="나의 상담사 기록">
      {library.loading ? (
        <p role="status">내 찜 목록을 확인하고 있어요.</p>
      ) : library.error || !valid ? (
        <CatalogFailure
          message={library.error || "현재 계정의 찜 목록을 확인하지 못했어요."}
          retry={library.reload}
        />
      ) : (
        <Button
          variant="outlineGold"
          disabled={busy}
          aria-pressed={isFavorite}
          onClick={() => void toggle()}
        >
          {isFavorite ? "찜 해제" : "선생님 찜하기"}
        </Button>
      )}
      {error && <CatalogFailure message={error} />}
      {viewError && (
        <p role="status" className="text-sm text-muted-foreground">
          최근 본 기록을 저장하지 못했어요. 소개 확인과 예약은 계속할 수 있습니다.
        </p>
      )}
    </section>
  );
}
