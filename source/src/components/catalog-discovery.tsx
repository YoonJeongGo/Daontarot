import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useCatalogVacationLoad } from "@/lib/use-catalog-vacation-load";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import { coarseOrigin, DISCOVERY_AREAS, DISCOVERY_TOPICS } from "@/lib/catalog-discovery";
import type { CatalogPreferences, CoarseOrigin, DiscoveryOptions } from "@/lib/catalog-discovery";
import type { CatalogQuery } from "@/lib/catalog.types";
import {
  discoveryNavigation,
  discoveryLoginReturn,
  discoveryOptionsFromSearch,
  normalizeDiscoverySearch,
  readDiscoveryConcerns,
  type DiscoverySearch,
} from "@/lib/catalog-discovery-state";
import {
  getCatalogPreferencesFn,
  getPopularCatalogTopicsFn,
  listCatalogDiscoveryFn,
  recordCatalogTopicFn,
  saveCatalogPreferencesFn,
} from "@/lib/catalog-discovery.functions";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass, CounselorCatalogCard } from "./catalog-ui";
import { CatalogPopularTopics } from "./catalog-popular-topics";

type DiscoveryNavigationProps = {
  catalog?: CatalogQuery;
  search?: DiscoverySearch;
  onSearchChange?: (search: DiscoverySearch) => void;
};
export function CatalogDiscovery(props: DiscoveryNavigationProps) {
  const { user, loading } = useAuth();
  return (
    <section
      id="discovery"
      aria-label="고민과 지역으로 탐색"
      className="space-y-4 rounded-2xl border border-gold/20 p-5"
    >
      <h2 className="font-display text-xl font-semibold">고민별 추천</h2>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        <DiscoveryAccount key={user?.id ?? "guest"} actorId={user?.id ?? null} {...props} />
      )}
    </section>
  );
}
function DiscoveryAccount({
  actorId,
  ...navigation
}: { actorId: string | null } & DiscoveryNavigationProps) {
  const getPreferences = useServerFn(getCatalogPreferencesFn);
  const preferences = useCommunityLoad(
    `catalog-preferences:${actorId}`,
    !!actorId,
    () => getPreferences(),
    false,
  );
  if (actorId && preferences.loading) return <p role="status">저장한 고민을 불러오고 있어요.</p>;
  if (actorId && (preferences.error || preferences.data?.actorId !== actorId))
    return (
      <CatalogFailure
        message="현재 계정의 선호를 불러오지 못했습니다."
        retry={preferences.reload}
      />
    );
  return (
    <DiscoveryControls
      key={actorId ?? "guest"}
      actorId={actorId}
      initial={preferences.data}
      reloadPreferences={preferences.reload}
      {...navigation}
    />
  );
}
export function DiscoveryControls({
  actorId,
  initial,
  reloadPreferences,
  catalog = {},
  search,
  onSearchChange,
}: {
  actorId: string | null;
  initial: CatalogPreferences | null;
  reloadPreferences: () => void;
} & DiscoveryNavigationProps) {
  const [localSearch, setLocalSearch] = useState<DiscoverySearch>({});
  const activeSearch = normalizeDiscoverySearch(search ?? localSearch);
  const [concerns, setConcerns] = useState<CatalogPreferences["concerns"]>(
    activeSearch.discoveryMode !== undefined
      ? readDiscoveryConcerns(activeSearch.discoveryConcerns)
      : (initial?.concerns ?? []),
  );
  const [savedConcerns, setSavedConcerns] = useState(initial?.concerns ?? []);
  const [revision, setRevision] = useState(initial?.revision ?? 0);
  const [origin, setOrigin] = useState<CoarseOrigin | null>(null);
  const [consent, setConsent] = useState(false);
  const [area, setArea] = useState(activeSearch.discoveryArea ?? "");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const alive = useCatalogAlive();
  const lock = useRef(false);
  const locationRequest = useRef(0);
  const navigate = (next: DiscoverySearch) => {
    setLocalSearch(next);
    onSearchChange?.(next);
  };
  const options = discoveryOptionsFromSearch(activeSearch, catalog, origin);
  useEffect(() => {
    setArea(activeSearch.discoveryArea ?? "");
  }, [activeSearch.discoveryArea]);
  useEffect(() => {
    if (activeSearch.discoveryMode !== undefined)
      setConcerns(readDiscoveryConcerns(activeSearch.discoveryConcerns));
  }, [activeSearch.discoveryMode, activeSearch.discoveryConcerns]);
  const getPreferences = useServerFn(getCatalogPreferencesFn);
  const savePreferences = useServerFn(saveCatalogPreferencesFn);
  const recordTopic = useServerFn(recordCatalogTopicFn);
  const discover = useServerFn(listCatalogDiscoveryFn);
  const getPopular = useServerFn(getPopularCatalogTopicsFn);
  const popular = useCommunityLoad("catalog-popular", true, () => getPopular());
  const results = useCatalogVacationLoad(
    `discovery:${actorId ?? "guest"}:${JSON.stringify(options)}`,
    !!options,
    () => discover({ data: options! }),
    (data) => data.items.map((item) => item.vacation),
  );
  useEffect(() => {
    const target = window.location.hash.slice(1);
    if (results.data?.items.some((item) => target === `discovery-counselor-${item.id}`))
      document.getElementById(target)?.scrollIntoView?.({ block: "start" });
  }, [results.data]);
  const save = async () => {
    if (!actorId || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const saved = await savePreferences({ data: { concerns, revision } });
      if (!alive.current) return;
      if (saved.actorId !== actorId) throw new Error("account_changed");
      setRevision(saved.revision);
      setSavedConcerns(saved.concerns);
      try {
        const checked = await getPreferences();
        if (!alive.current) return;
        if (checked.actorId !== actorId) throw new Error("account_changed");
        setConcerns(checked.concerns);
        setSavedConcerns(checked.concerns);
        setRevision(checked.revision);
        setMessage("저장했어요.");
      } catch {
        if (alive.current)
          setMessage("저장했지만 다시 불러오지 못했어요. 새로고침 후 확인해 주세요.");
      }
    } catch {
      if (alive.current)
        setError(
          "선호를 저장하지 못했습니다. 다른 창에서 변경되었다면 저장된 고민을 다시 불러와주세요. 현재 선택은 유지됩니다.",
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const browse = (mode: DiscoveryOptions["mode"], selected = concerns) => {
    setMessage("");
    setError("");
    if (mode === "nearby" && !origin && !area) {
      setError("현재 위치 사용에 동의하거나 기준 지역을 선택해주세요.");
      return;
    }
    navigate(discoveryNavigation(mode, selected, area));
    if (mode === "concerns" && actorId) {
      void Promise.all(selected.map((topic) => recordTopic({ data: { topic } })))
        .then((saved) => {
          if (!alive.current) return;
          if (saved.some((item) => item.actorId !== actorId)) throw new Error("account_changed");
          popular.reload();
        })
        .catch(() => {
          if (alive.current)
            setMessage("추천 조회는 계속됩니다. 선택 주제 집계는 저장하지 못했습니다.");
        });
    }
  };
  const clearLocation = () => {
    locationRequest.current += 1;
    setLocating(false);
    setOrigin(null);
    setArea("");
    if (activeSearch.discoveryMode === "nearby") navigate({});
  };
  const locate = () => {
    if (!consent || locating) return;
    const request = ++locationRequest.current;
    setLocating(true);
    setError("");
    if (!navigator.geolocation) {
      setLocating(false);
      setError("위치 기능을 사용할 수 없습니다. 기준 지역을 직접 선택해주세요.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!alive.current || locationRequest.current !== request) return;
        try {
          setOrigin(coarseOrigin(position.coords.latitude, position.coords.longitude));
          setArea("");
          setMessage(
            "대략 위치를 이 화면에서만 사용합니다. 지역 대표 위치와의 직선 거리이며 실제 이동 거리와 다릅니다.",
          );
        } catch {
          setError("위치를 확인하지 못했습니다. 기준 지역을 직접 선택해주세요.");
        }
        setLocating(false);
      },
      () => {
        if (!alive.current || locationRequest.current !== request) return;
        setLocating(false);
        setError(
          "위치 권한이 없거나 조회하지 못했습니다. 아래 기준 지역을 직접 선택해 계속할 수 있어요.",
        );
      },
      { enableHighAccuracy: false, timeout: 5000, maximumAge: 600000 },
    );
  };
  return (
    <div className="space-y-5">
      <fieldset disabled={busy} className="space-y-3">
        <legend className="text-sm font-medium">내 고민 (여러 개 선택 가능)</legend>
        <div className="flex flex-wrap gap-3">
          {DISCOVERY_TOPICS.map((topic) => (
            <label
              key={topic}
              className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"
            >
              <input
                type="checkbox"
                checked={concerns.includes(topic)}
                onChange={(e) =>
                  setConcerns((old) =>
                    e.target.checked ? [...old, topic] : old.filter((x) => x !== topic),
                  )
                }
              />
              {topic}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            data-testid="catalog-discover-concerns"
            variant="gold"
            type="button"
            disabled={!concerns.length}
            onClick={() => browse("concerns")}
          >
            추천 보기
          </Button>
          {actorId ? (
            <>
              <Button
                data-testid="catalog-preferences-save"
                type="button"
                variant="outlineGold"
                onClick={() => void save()}
              >
                저장
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const changed = JSON.stringify(concerns) !== JSON.stringify(savedConcerns);
                  if (!changed || window.confirm("현재 선택을 버리고 저장한 고민을 불러올까요?"))
                    reloadPreferences();
                }}
              >
                최신 내용 불러오기
              </Button>
            </>
          ) : (
            <Link
              to="/login"
              search={{ redirectTo: discoveryLoginReturn(catalog, activeSearch) }}
              className="inline-flex min-h-11 items-center text-sm underline"
            >
              로그인하면 선호를 저장할 수 있어요
            </Link>
          )}
        </div>
      </fieldset>
      {concerns.length > 0 && (
        <nav aria-label="선택한 고민 이야기" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="font-medium">커뮤니티</span>
          {concerns.map((concern) => (
            <a
              key={concern}
              href={`/community?${new URLSearchParams({ query: concern })}`}
              className="inline-flex min-h-11 items-center underline"
            >
              {concern} 글
            </a>
          ))}
        </nav>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer py-2">추천·인기 주제 기준</summary>
        <p>
          추천은 선택한 고민과 상담사가 등록한 주제의 일치 여부를 기준으로 해요. 상담 효과나
          적중률을 보장하지 않아요.
        </p>
        <p className="mt-2">
          로그인 후 추천을 조회한 주제는 하루 한 번 집계해요. 최근 7일 동안 5명 이상이 선택한 주제만
          공개하며, 자유 검색어와 질문 본문은 공개하지 않아요.
        </p>
      </details>
      <CatalogPopularTopics
        {...popular}
        onSelect={(topic) => {
          setConcerns([topic]);
          browse("concerns", [topic]);
        }}
      />
      <details
        className="space-y-3 rounded-xl border p-4"
        open={
          activeSearch.discoveryMode === "nearby" || activeSearch.discoveryMode === "regular"
            ? true
            : undefined
        }
      >
        <summary className="cursor-pointer text-sm font-medium">지역·재상담으로 찾기</summary>
        <p className="text-xs text-muted-foreground">
          선생님이 등록한 활동 지역을 기준으로 거리를 비교해요. 가까운 선생님도 방문 상담이
          가능한지는 따로 문의해 주세요. 지금 상담을 원하시면{" "}
          <Link
            to="/instant"
            className="inline-flex min-h-11 items-center text-gold underline underline-offset-4"
          >
            실시간 상담
          </Link>
          에서 신청 가능한 선생님을 확인해 주세요.
        </p>
        {activeSearch.discoveryMode === "nearby" && !options && (
          <p role="status" className="text-sm">
            기준 지역을 선택하거나 현재 위치를 다시 확인해주세요.
          </p>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              if (!e.target.checked) clearLocation();
            }}
          />
          현재 위치를 대략적인 지역으로 줄여 이번 탐색에 사용하는 데 동의합니다. 위치는 계정에
          저장하지 않습니다.
        </label>
        <div className="flex flex-wrap gap-3">
          <Button variant="outlineGold" disabled={!consent || locating} onClick={locate}>
            {locating ? "위치 확인 중" : "현재 위치 사용"}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setConsent(false);
              clearLocation();
            }}
          >
            위치 사용 해제
          </Button>
        </div>
        <label className="block space-y-2 text-sm">
          위치 동의 없이 기준 지역 선택
          <select
            className={catalogFieldClass}
            value={area}
            onChange={(e) => {
              locationRequest.current += 1;
              setLocating(false);
              setArea(e.target.value);
              const selected = DISCOVERY_AREAS.find((entry) => entry[0] === e.target.value);
              setOrigin(selected ? { latitude: selected[2], longitude: selected[3] } : null);
              if (activeSearch.discoveryMode === "nearby")
                navigate({
                  ...activeSearch,
                  discoveryArea: selected?.[0],
                  discoveryPage: 1,
                });
            }}
          >
            <option value="">지역을 선택해주세요</option>
            {DISCOVERY_AREAS.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-3">
          <Button variant="outlineGold" onClick={() => browse("nearby")}>
            지역 거리 가까운순
          </Button>
          <Button variant="outlineGold" onClick={() => browse("regular")}>
            재상담 고객 비율순
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          재상담 비율은 최근 365일 완료 상담 고객 중 같은 상담사를 두 번 이상 이용한 고객의
          비율입니다. 상담사 본인·TEST 예약은 제외하고 고객 5명 이상일 때만 표시합니다. HOT·TOP
          점수와 별개입니다.
        </p>
      </details>
      {error && <CatalogFailure message={error} />}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {results.loading && <p role="status">탐색 결과를 확인하고 있어요.</p>}
      {results.error && <CatalogFailure message={results.error} retry={results.reload} />}
      {results.data && (
        <section
          aria-label="추가 탐색 결과"
          data-testid="catalog-discovery-results"
          className="space-y-4"
        >
          <h3 className="font-medium">
            {results.data.mode === "concerns"
              ? "선택 고민이 일치하는 선생님"
              : results.data.mode === "nearby"
                ? "공개 지역 거리가 가까운 선생님"
                : "재상담 고객 비율이 높은 선생님"}{" "}
            · {results.data.total}명
          </h3>
          <p className="text-xs text-muted-foreground">
            위 검색 조건을 적용했어요. 같은 순위에서는{" "}
            {
              (
                {
                  name: "이름순",
                  newest: "신규 등록순",
                  price_asc: "낮은 가격순",
                  reviews: "후기 많은순",
                  rating: "평점순",
                } as const
              )[options?.catalog?.sort ?? "name"]
            }
            으로 보여요.
          </p>
          {!results.data.items.length ? (
            <p className="text-sm text-muted-foreground">
              조건을 충족하는 등록 정보나 집계가 아직 없습니다. 아래 전체 검색은 계속 사용할 수
              있어요.
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {results.data.items.map((item) => (
                <div
                  key={item.id}
                  data-testid={`discovery-counselor-${item.id}`}
                  className="min-w-0 space-y-2"
                >
                  <CounselorCatalogCard
                    counselor={item}
                    search={{ ...catalog, ...activeSearch }}
                    anchorPrefix="discovery-counselor"
                  />
                  <p className="text-sm" data-testid="catalog-discovery-reason">
                    {results.data!.mode === "concerns"
                      ? `추천 이유: 등록한 고민 주제 ${item.matchedConcerns.join(" · ")} 일치`
                      : results.data!.mode === "nearby"
                        ? `${item.area?.label} 대표 위치까지 ${item.distanceKm === 0 ? "10km 미만" : `약 ${item.distanceKm}km`} (대략 직선 거리)`
                        : `재상담 고객 비율 ${item.regularRatio.percentage}% · 최근 ${item.regularRatio.days}일`}
                  </p>
                </div>
              ))}
            </div>
          )}
          <nav aria-label="추가 탐색 페이지" className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              disabled={results.data.page <= 1}
              onClick={() => navigate({ ...activeSearch, discoveryPage: results.data!.page - 1 })}
            >
              이전
            </Button>
            <span className="text-sm">
              {results.data.page} / {Math.max(1, Math.ceil(results.data.total / results.data.size))}
            </span>
            <Button
              variant="outline"
              disabled={
                results.data.page * results.data.size >= results.data.total ||
                results.data.page >= 1000
              }
              onClick={() => navigate({ ...activeSearch, discoveryPage: results.data!.page + 1 })}
            >
              다음
            </Button>
            <Button variant="outline" onClick={() => navigate({})}>
              추가 탐색 결과 닫기
            </Button>
          </nav>
        </section>
      )}
    </div>
  );
}
