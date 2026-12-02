import { useEffect, useRef } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { getTarotistDiscoveryFn } from "@/lib/community.functions";
import {
  presenceLabel,
  safeCounselorPhoto,
  HOME_RANKINGS_ANCHOR,
  homeRankingAnchor,
  resolveHomeRankingHash,
  type DiscoveryCounselor,
  type DiscoverySnapshot,
  type HomeRankingKind,
} from "@/lib/community-types";
import { useCatalogVacationLoad } from "@/lib/use-catalog-vacation-load";
import { CatalogVacationSummary } from "./catalog-vacation";
import { restoreHomeRankingFocus } from "@/lib/home-ranking-focus";

function CounselorCard({
  counselor,
  rankKind,
  vacationReady = true,
}: {
  counselor: DiscoveryCounselor;
  rankKind?: HomeRankingKind;
  vacationReady?: boolean;
}) {
  const photo = safeCounselorPhoto(counselor.photoUrl);
  return (
    <article
      id={rankKind ? homeRankingAnchor(rankKind, counselor.tarotistId) : undefined}
      tabIndex={rankKind ? -1 : undefined}
      aria-label={rankKind ? `${counselor.name} 선생님` : undefined}
      className="min-w-0 scroll-mt-24 rounded-xl border border-gold/20 bg-card/40 p-4 space-y-2"
    >
      <div className="flex items-center gap-3">
        {photo && (
          <img
            src={photo}
            alt={`${counselor.name} 선생님`}
            loading="lazy"
            className="h-12 w-12 rounded-full object-cover"
            referrerPolicy="no-referrer"
          />
        )}
        <h3 className="min-w-0 break-words font-semibold">
          {counselor.rank && <span className="text-gold mr-2">{counselor.rank}위</span>}
          {counselor.name}
        </h3>
      </div>
      <p className="text-sm text-muted-foreground">{counselor.specialty}</p>
      <p className="text-sm">{presenceLabel[counselor.presence] ?? "접속 상태 확인 중"}</p>
      <CatalogVacationSummary vacation={vacationReady ? counselor.vacation : undefined}>
        <Link
          to="/counselors/$tarotistId"
          params={{ tarotistId: counselor.tarotistId }}
          search={rankKind ? { homeRank: rankKind } : {}}
          hash="vacation"
          className="inline-block underline underline-offset-4"
        >
          휴가 일정 보기
        </Link>
      </CatalogVacationSummary>
      {counselor.reviewCount !== undefined && (
        <p className="text-sm">
          {counselor.averageRating == null
            ? "아직 후기가 없습니다"
            : `평균 ${Number(counselor.averageRating).toFixed(1)} / 5 · 후기 ${counselor.reviewCount}개`}
        </p>
      )}
      <Button variant="outlineGold" size="sm" asChild>
        <Link
          to="/counselors/$tarotistId"
          params={{ tarotistId: counselor.tarotistId }}
          search={rankKind ? { homeRank: rankKind } : {}}
        >
          선생님 소개 보기
        </Link>
      </Button>
      <Button variant="outlineGold" size="sm" asChild>
        <Link to="/consult" search={{ tarotistId: counselor.tarotistId }}>
          예약 가능 시간 확인
        </Link>
      </Button>
    </article>
  );
}
function RankedList({
  title,
  description,
  snapshot,
  kind,
  vacationReady,
}: {
  title: string;
  description: string;
  snapshot: DiscoverySnapshot;
  kind: HomeRankingKind;
  vacationReady: boolean;
}) {
  return (
    <section
      id={homeRankingAnchor(kind)}
      tabIndex={-1}
      aria-label={title}
      className="scroll-mt-24 space-y-4"
    >
      <h2 className="font-display text-2xl font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
      {snapshot.stale && (
        <p role="status" className="text-amber-300 text-sm">
          최신 집계를 확인하지 못했습니다. 아래는 이전 집계입니다.
        </p>
      )}
      {snapshot.generatedAt && (
        <p className="text-xs text-muted-foreground">
          집계 시각:{" "}
          {new Date(snapshot.generatedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} (한국
          시간)
        </p>
      )}
      {!snapshot.items.length ? (
        <p className="text-muted-foreground">인기 데이터를 모으고 있어요</p>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {snapshot.items.map((counselor) => (
            <CounselorCard
              key={counselor.tarotistId}
              counselor={counselor}
              rankKind={kind}
              vacationReady={vacationReady}
            />
          ))}
        </div>
      )}
    </section>
  );
}
export function TarotistDiscovery() {
  const load = useServerFn(getTarotistDiscoveryFn);
  // A refresh keeps the last public snapshot mounted so focus/scroll are not
  // lost while waiting. A failed response still uses the shared error state.
  const result = useCatalogVacationLoad(
    "public-discovery",
    true,
    () => load(),
    (data) => [...data.presence, ...data.hot.items, ...data.top.items].map((item) => item.vacation),
    { preserveDataOnRefresh: true, refreshInterval: 60_000 },
  );
  const hash = useRouterState({ select: (state) => state.location.hash });
  const restoredHash = useRef<string | null>(null);
  useEffect(() => {
    const destination = resolveHomeRankingHash(hash);
    if (!destination) {
      restoredHash.current = null;
      return;
    }
    if (restoredHash.current === hash || !result.data) return;
    // The snapshot arrives after navigation. If the card left the current rank,
    // restore its own list instead. Periodic refreshes must not steal scroll.
    if (restoreHomeRankingFocus(hash)) restoredHash.current = hash;
  }, [hash, result.data]);
  return (
    <div className="container mx-auto px-4 py-12 space-y-10" aria-label="선생님 찾기">
      {result.data && (
        <section className="space-y-4">
          <h2 className="font-display text-2xl font-semibold">접속 중인 선생님</h2>
          <p className="text-sm text-muted-foreground">
            접속 상태와 예약 가능한 시간은 별개입니다. 즉시 상담 가능을 뜻하지 않습니다.
          </p>
          {!result.data.presence.length ? (
            <p className="text-muted-foreground">현재 접속 상태로 확인된 선생님이 없습니다.</p>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {result.data.presence.map((counselor) => (
                <CounselorCard
                  key={counselor.tarotistId}
                  counselor={counselor}
                  vacationReady={!result.loading}
                />
              ))}
            </div>
          )}
        </section>
      )}
      <section
        id={HOME_RANKINGS_ANCHOR}
        tabIndex={-1}
        className="scroll-mt-24 space-y-10"
        aria-label="인기 선생님"
      >
        {result.loading && <p role="status">선생님 정보를 확인하고 있어요.</p>}
        {result.error && (
          <div role="alert">
            <p>{result.error}</p>
            <Button variant="outlineGold" size="sm" onClick={result.reload}>
              선생님 정보 다시 시도
            </Button>
          </div>
        )}
        {result.data && (
          <>
            <RankedList
              kind="hot"
              title={`최근 ${result.data.policy.hotDays}일 HOT 선생님`}
              description={`서로 다른 완료 고객 ${result.data.policy.hotMinCustomers}명 이상인 선생님을 고객 수 순으로 보여드려요. 테스트 거래는 제외하며 ${result.data.policy.refreshMode === "on-read" ? "페이지 조회 시 " : ""}약 ${result.data.policy.hotRefreshSeconds / 60}분 간격으로 갱신합니다.`}
              snapshot={result.data.hot}
              vacationReady={!result.loading}
            />
            <RankedList
              kind="top"
              title="전체 TOP 선생님"
              description={`고객별 가장 최근 완료 상담의 후기 1개씩을 반영합니다. 평가 고객 ${result.data.policy.topMinCustomers}명 이상부터 보정 평점으로 정렬하며 ${result.data.policy.refreshMode === "on-read" ? "페이지 조회 시 하루가 지난 집계를 새로 계산하고" : "하루 1회 갱신하고"} 후기 변경도 반영합니다.`}
              snapshot={result.data.top}
              vacationReady={!result.loading}
            />
          </>
        )}
      </section>
      {result.data && (
        <details className="text-sm text-muted-foreground">
          <summary>순위 산정 기준</summary>
          <p className="mt-2">
            평균 별점은 공개 후기 전체의 평균입니다. 순위에는 (평가 고객 수 × 고객별 평균 +{" "}
            {result.data.policy.priorWeight} × 플랫폼 고객별 평균) ÷ (평가 고객 수 +{" "}
            {result.data.policy.priorWeight})를 사용합니다. 접속 상태·신고·고객 차단·사후 환불만으로
            순위를 바꾸지 않습니다.
          </p>
          <p>기준 버전: {result.data.policy.version}</p>
          <p>
            과거 완료 시각을 확인할 수 없는 상담 후기는 공개 평균에는 포함하고 HOT·TOP 순위
            표본에서는 제외합니다.
          </p>
        </details>
      )}
    </div>
  );
}
