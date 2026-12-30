import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { publicServerFnFetch } from "@/integrations/supabase/public-server-fn-fetch";
import { HOME_RANKINGS_ANCHOR } from "@/lib/community-types";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useCatalogVacationLoad } from "@/lib/use-catalog-vacation-load";
import { searchPublicFn, searchSignedFn } from "@/lib/unified-search.functions";
import {
  SEARCH_GROUPS,
  safeSearchHref,
  parseSearchNavigation,
  searchConcernDestination,
  unifiedSearchHref,
  type SearchFilters,
} from "@/lib/unified-search";
import { listCounselorsFn } from "@/lib/catalog.functions";
import { getPopularCatalogTopicsFn } from "@/lib/catalog-discovery.functions";
import { CATALOG_FIELDS, CATALOG_METHODS } from "@/lib/catalog.types";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { SupportLoadState, SupportPager, supportInput } from "./support-ui";
import { CatalogPopularTopics } from "./catalog-popular-topics";
import { CatalogVacationSummary } from "./catalog-vacation";

export function UnifiedSearchPage({
  filters,
  onFilter,
}: {
  filters: SearchFilters;
  onFilter: (filters: SearchFilters) => void;
}) {
  const { user, loading, error, retryConnection } = useAuth();
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 pt-6 pb-32 space-y-5">
        <h1 className="text-2xl font-bold">통합검색</h1>
        <SearchView
          ownerId={loading || error ? null : (user?.id ?? null)}
          authLoading={loading}
          authError={!!error}
          retryConnection={retryConnection}
          filters={filters}
          onFilter={onFilter}
        />
      </main>
      <SiteFooter />
    </>
  );
}
function SearchView({
  ownerId,
  authLoading,
  authError,
  retryConnection,
  filters,
  onFilter,
}: {
  ownerId: string | null;
  authLoading: boolean;
  authError: boolean;
  retryConnection: () => void;
  filters: SearchFilters;
  onFilter: (filters: SearchFilters) => void;
}) {
  const [query, setQuery] = useState(filters.query);
  const [previousOwner, setPreviousOwner] = useState(ownerId);
  const queryInput = useRef<HTMLInputElement>(null);
  // Preserve a visitor's draft during initial sign-in, but clear an outgoing account's draft.
  if (previousOwner !== ownerId) {
    setPreviousOwner(ownerId);
    if (previousOwner !== null) setQuery(filters.query);
  }
  // URL is authoritative for back/forward and direct links; unsent input is not persisted.
  useEffect(() => setQuery(filters.query), [filters.query]);
  const publicSearch = useServerFn(searchPublicFn),
    signedSearch = useServerFn(searchSignedFn);
  const listCounselors = useServerFn(listCounselorsFn);
  const getPopular = useServerFn(getPopularCatalogTopicsFn);
  const popular = useCommunityLoad("search-popular-topics", true, () =>
    getPopular({ fetch: publicServerFnFetch }),
  );
  const topics = useCommunityLoad("search-concern-topics", true, () =>
    listCounselors({ data: { size: 1 }, fetch: publicServerFnFetch }),
  );
  const personalUnavailable = !!filters.consulted && !ownerId;
  const state = useCatalogVacationLoad(
    `search:${ownerId}:${authError}:${JSON.stringify(filters)}`,
    !!filters.query && !personalUnavailable,
    async () => {
      const result = ownerId
        ? await signedSearch({ data: filters })
        : await publicSearch({ data: filters, fetch: publicServerFnFetch });
      if (filters.consulted && result.actorId !== ownerId)
        throw Error("상담한 선생님 목록을 확인하지 못했습니다. 다시 시도해 주세요.");
      return result;
    },
    (data) =>
      data.groups
        .filter((group) => group.kind === "counselors")
        .flatMap((group) => group.items.map((item) => item.vacation)),
  );
  const select = (group: SearchFilters["group"]) => onFilter({ ...filters, group, page: 1 });
  const changeCounselors = (patch: Partial<SearchFilters>) =>
    onFilter(parseSearchNavigation({ ...filters, ...patch, page: 1 }));
  const regions = topics.data?.regions ?? [];
  const concerns = topics.data?.concerns ?? [];
  return (
    <>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onFilter({ ...filters, query: query.trim(), page: 1 });
        }}
      >
        <label className="min-w-0 basis-full sm:flex-1">
          <span className="sr-only">통합 검색어</span>
          <input
            ref={queryInput}
            type="search"
            maxLength={80}
            className={supportInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="상담사와 글을 찾아보세요"
          />
        </label>
        <Button>검색</Button>
        {!!query && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setQuery("");
              onFilter({ ...filters, query: "", page: 1 });
              queryInput.current?.focus();
            }}
          >
            지우기
          </Button>
        )}
      </form>
      <Link
        to="/"
        hash={HOME_RANKINGS_ANCHOR}
        className="inline-flex min-h-11 items-center underline"
      >
        인기 선생님 순위 보기
      </Link>
      <CatalogPopularTopics
        {...popular}
        onSelect={(topic) => {
          setQuery(topic);
          onFilter(parseSearchNavigation({ ...filters, query: topic, page: 1 }));
        }}
      />
      <section aria-label="고민으로 선생님 찾기" className="space-y-3">
        <h2 className="text-sm font-semibold">고민으로 선생님 찾기</h2>
        <SupportLoadState {...topics} />
        {topics.data &&
          (topics.data.concerns.length ? (
            <div className="flex flex-wrap gap-2">
              {topics.data.concerns.map((concern) => (
                <Button key={concern} variant="outline" size="sm" asChild>
                  <Link to="/counselors" search={searchConcernDestination(filters, concern)}>
                    {concern}
                  </Link>
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">등록된 고민 주제가 없어요.</p>
          ))}
      </section>
      <nav aria-label="검색 범위" className="flex flex-wrap gap-2">
        {Object.entries(SEARCH_GROUPS).map(([key, title]) => (
          <Button
            key={key}
            variant={filters.group === key ? "default" : "outline"}
            aria-current={filters.group === key ? "page" : undefined}
            onClick={() => select(key as SearchFilters["group"])}
          >
            {title}
          </Button>
        ))}
      </nav>
      {(filters.group === "all" || filters.group === "counselors") && (
        <section aria-label="상담사 검색 조건" className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="font-semibold">상담사 조건</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="min-w-0 space-y-1 text-sm">
              활동 지역
              <select
                className={supportInput}
                value={filters.region ?? ""}
                onChange={(e) => changeCounselors({ region: e.target.value })}
              >
                <option value="">전체 지역</option>
                {filters.region && !regions.includes(filters.region) && (
                  <option value={filters.region}>{filters.region}</option>
                )}
                {regions.map((region) => (
                  <option key={region} value={region}>
                    {region}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0 space-y-1 text-sm">
              고민 주제
              <select
                className={supportInput}
                value={filters.concern ?? ""}
                onChange={(e) => changeCounselors({ concern: e.target.value })}
              >
                <option value="">전체 고민</option>
                {filters.concern && !concerns.includes(filters.concern) && (
                  <option value={filters.concern}>{filters.concern}</option>
                )}
                {concerns.map((concern) => (
                  <option key={concern} value={concern}>
                    {concern}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0 space-y-1 text-sm">
              상담 분야
              <select
                className={supportInput}
                value={filters.field ?? "all"}
                onChange={(e) =>
                  changeCounselors({ field: e.target.value === "tarot" ? "tarot" : "all" })
                }
              >
                <option value="all">전체 분야</option>
                {CATALOG_FIELDS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0 space-y-1 text-sm">
              이용 방식
              <select
                className={supportInput}
                value={filters.method ?? "all"}
                onChange={(e) =>
                  changeCounselors({ method: e.target.value === "booking" ? "booking" : "all" })
                }
              >
                <option value="all">전체 방식</option>
                {CATALOG_METHODS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0 space-y-1 text-sm">
              정렬
              <select
                className={supportInput}
                value={filters.sort ?? "name"}
                onChange={(e) =>
                  changeCounselors({ sort: e.target.value as SearchFilters["sort"] })
                }
              >
                <option value="name">이름순</option>
                <option value="newest">신규 등록순</option>
                <option value="price_asc">낮은 가격순</option>
                <option value="reviews">후기 많은순</option>
                <option value="rating">평점순</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            {authLoading ? null : ownerId ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!!filters.consulted}
                  onChange={(e) =>
                    changeCounselors({ consulted: e.target.checked ? true : undefined })
                  }
                />
                내가 상담한 선생님
              </label>
            ) : authError ? (
              !personalUnavailable && (
                <Button type="button" variant="outline" onClick={retryConnection}>
                  내 상담 이력 연결 재시도
                </Button>
              )
            ) : (
              <Link
                className="inline-flex min-h-11 items-center underline underline-offset-4"
                to="/login"
                search={{
                  redirectTo: unifiedSearchHref(
                    parseSearchNavigation({ ...filters, consulted: true, page: 1 }),
                  ),
                }}
              >
                내가 상담한 선생님
              </Link>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={filters.online ?? false}
                onChange={(e) => changeCounselors({ online: e.target.checked })}
              />
              접속 중인 선생님
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={filters.today ?? false}
                onChange={(e) => changeCounselors({ today: e.target.checked })}
              />
              오늘 예약 가능
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={filters.noteSupport === true}
                onChange={(e) => changeCounselors({ noteSupport: e.target.checked || undefined })}
              />
              상담노트 지원
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={filters.coupons ?? false}
                onChange={(e) => changeCounselors({ coupons: e.target.checked })}
              />
              쿠폰
            </label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onFilter({ query: filters.query, group: filters.group, page: 1 })}
            >
              조건 초기화
            </Button>
          </div>
        </section>
      )}
      {personalUnavailable ? (
        <div className="space-y-2 rounded-xl border p-4">
          {authLoading ? (
            <p role="status">내 상담 이력을 확인하고 있어요.</p>
          ) : authError ? (
            <>
              <p role="alert">계정 연결을 확인하지 못해 내 상담 이력을 보여드릴 수 없어요.</p>
              <Button type="button" onClick={retryConnection}>
                내 상담 이력 연결 재시도
              </Button>
            </>
          ) : (
            <>
              <p>상담한 선생님을 보려면 로그인해 주세요.</p>
              <Button asChild>
                <Link to="/login" search={{ redirectTo: unifiedSearchHref(filters) }}>
                  로그인
                </Link>
              </Button>
            </>
          )}
          <Button variant="outline" onClick={() => changeCounselors({ consulted: undefined })}>
            전체 선생님 보기
          </Button>
        </div>
      ) : !filters.query ? (
        <p className="text-sm text-muted-foreground">검색어를 입력해 주세요.</p>
      ) : (
        <>
          <SupportLoadState {...state} />
          {state.data?.groups.map((group) => (
            <section
              key={group.kind}
              className="space-y-3"
              aria-label={`${SEARCH_GROUPS[group.kind]} 검색 결과`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">
                  {SEARCH_GROUPS[group.kind]} {group.total}
                </h2>
                {filters.group === "all" && group.total > group.items.length && (
                  <Button variant="ghost" onClick={() => select(group.kind)}>
                    {SEARCH_GROUPS[group.kind]} 더보기
                  </Button>
                )}
              </div>
              <ul className="divide-y rounded-xl border bg-card">
                {group.items.map((item) => {
                  const href = safeSearchHref(item, group.kind, filters);
                  return (
                    <li
                      key={item.id}
                      id={`search-${group.kind}-${item.id}`}
                      className="p-4 space-y-2 scroll-mt-28"
                      data-testid={`search-${group.kind}-item`}
                    >
                      {item.private && (
                        <p className="text-xs text-muted-foreground">지정 상담사에게만</p>
                      )}
                      {href ? (
                        <a className="font-semibold underline break-words" href={href}>
                          {item.title}
                        </a>
                      ) : (
                        <p className="font-semibold break-words">{item.title}</p>
                      )}
                      <p className="line-clamp-3 break-words text-sm">{item.summary}</p>
                      {group.kind === "counselors" && (
                        <CatalogVacationSummary vacation={item.vacation}>
                          {href && (
                            <a
                              className="inline-block underline underline-offset-4"
                              href={`${href.split("#")[0]}#vacation`}
                            >
                              휴가 일정 보기
                            </a>
                          )}
                        </CatalogVacationSummary>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!group.total && <p className="text-sm text-muted-foreground">검색 결과가 없어요.</p>}
              {group.total > 0 && !group.items.length && (
                <p className="text-sm text-muted-foreground">이 페이지에는 결과가 없어요.</p>
              )}
              {filters.group !== "all" && group.total > 0 && (
                <SupportPager {...group} onPage={(page) => onFilter({ ...filters, page })} />
              )}
            </section>
          ))}
        </>
      )}
    </>
  );
}
