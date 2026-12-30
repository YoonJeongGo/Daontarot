import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  createFileRoute,
  Link,
  Outlet,
  useMatch,
  useNavigate,
  type SearchSchemaInput,
} from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { Button } from "@/components/ui/button";
import { CatalogFailure, CounselorCatalogCard, catalogFieldClass } from "@/components/catalog-ui";
import { COUNSELOR_COMPARISON_LIMIT, CounselorComparison } from "@/components/counselor-comparison";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import { CounselorLibrary } from "@/components/counselor-library";
import { CatalogDiscovery } from "@/components/catalog-discovery";
import { listCounselorsFn, recordCatalogSearchFn } from "@/lib/catalog.functions";
import { listConsultedCounselorsFn } from "@/lib/catalog-consulted.functions";
import { consultedCatalogReadError } from "@/lib/catalog-consulted";
import {
  CATALOG_FIELDS,
  CATALOG_METHODS,
  type CatalogMutationResult,
  type CatalogQuery,
  type CatalogSort,
  type CounselorCard,
  type CounselorPage,
} from "@/lib/catalog.types";
import {
  catalogFilterChange,
  normalizeCatalogSearch,
  publicCatalogQuery,
  consultedCatalogReturn,
} from "@/lib/catalog-ui-state";
import {
  discoveryFilterChange,
  normalizeDiscoverySearch,
  type DiscoverySearch,
} from "@/lib/catalog-discovery-state";
import { useAuth } from "@/lib/auth";
import { parseSearchNavigation } from "@/lib/unified-search";
import { announceCommunityChange } from "@/lib/use-community-load";
import { useCatalogVacationLoad } from "@/lib/use-catalog-vacation-load";

export const Route = createFileRoute("/counselors")({
  validateSearch: (search: CatalogQuery & DiscoverySearch & SearchSchemaInput) => ({
    ...normalizeCatalogSearch(search),
    ...normalizeDiscoverySearch(search),
  }),
  head: () => ({
    meta: [
      { title: "선생님 찾기 | 다온신타로" },
      { name: "description", content: "등록된 상담사 소개와 후기, 예약 가능한 시간을 확인하세요." },
    ],
  }),
  component: CounselorsRoute,
});

function CounselorsRoute() {
  const detail = useMatch({ from: "/counselors/$tarotistId", shouldThrow: false });
  return detail ? <Outlet /> : <CounselorsPage />;
}

export function CounselorsPage() {
  const { user, loading, error } = useAuth();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const catalog = normalizeCatalogSearch(search);
  const discovery = normalizeDiscoverySearch(search);
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="container mx-auto max-w-6xl flex-1 space-y-5 px-4 py-6">
        <div className="space-y-3">
          <h1 className="font-display text-3xl font-semibold">선생님 찾기</h1>
          <Link
            to="/help"
            hash="counselor-screening"
            className="inline-flex min-h-11 items-center underline"
          >
            상담사 심사 기준 보기
          </Link>
        </div>
        <CatalogSession
          key={user?.id ?? "guest"}
          actorId={user?.id ?? null}
          authLoading={loading}
          authError={!!error}
          search={catalog}
          discovery={discovery}
        />
        {!catalog.consulted && (
          <CatalogDiscovery
            catalog={catalog}
            search={discovery}
            onSearchChange={(next) =>
              void navigate({
                to: "/counselors",
                search: { ...catalog, ...next },
                hash: "discovery",
                resetScroll: false,
              })
            }
          />
        )}
        <CounselorLibrary mode="searches" />
      </main>
      <SiteFooter />
    </div>
  );
}

function CatalogSession({
  actorId,
  authLoading,
  authError,
  search,
  discovery,
}: {
  actorId: string | null;
  authLoading: boolean;
  authError: boolean;
  search: ReturnType<typeof normalizeCatalogSearch>;
  discovery: DiscoverySearch;
}) {
  const navigate = useNavigate();
  const list = useServerFn(listCounselorsFn);
  const listConsulted = useServerFn(listConsultedCounselorsFn);
  const recordSearch = useServerFn(recordCatalogSearchFn);
  const personalScope = `${actorId ?? "guest"}:${authLoading || authError ? "unverified" : "ready"}:${JSON.stringify(search)}`;
  const personal = useRef<{ scope: string; epoch: number; value: CounselorPage | null }>({
    scope: personalScope,
    epoch: 0,
    value: null,
  });
  if (personal.current.scope !== personalScope)
    personal.current = { scope: personalScope, epoch: personal.current.epoch + 1, value: null };
  const result = useCatalogVacationLoad(
    `catalog:${actorId ?? "guest"}:${JSON.stringify(search)}`,
    !search.consulted || (!!actorId && !authLoading && !authError),
    async () => {
      const query = publicCatalogQuery(search);
      if (!search.consulted) return list({ data: query });
      const epoch = personal.current.epoch;
      const own = await listConsulted({ data: query });
      if (own.actorId !== actorId) throw Error(consultedCatalogReadError);
      if (personal.current.epoch === epoch && personal.current.scope === personalScope)
        personal.current.value = own;
      return own;
    },
    (data) => data.items.map((item) => item.vacation),
  );
  const data = search.consulted && result.data !== personal.current.value ? null : result.data;
  const searchInput = useRef<HTMLInputElement>(null);
  const noteFilterRef = useRef<HTMLInputElement>(null);
  const resetFiltersRef = useRef<HTMLButtonElement>(null);
  const noteFocusAfterChange = useRef<boolean | null>(null);
  useEffect(() => {
    if (
      noteFocusAfterChange.current === null ||
      noteFocusAfterChange.current !== !!search.noteSupport ||
      result.loading
    )
      return;
    noteFocusAfterChange.current = null;
    (noteFilterRef.current ?? resetFiltersRef.current)?.focus();
  }, [search.noteSupport, result.loading]);
  const [query, setQuery] = useState(search.query);
  const [historyError, setHistoryError] = useState("");
  const [comparison, setComparison] = useState<CounselorCard[]>([]);
  const toggleComparison = (counselor: CounselorCard) => {
    setComparison((selected) => {
      if (selected.some(({ id }) => id === counselor.id))
        return selected.filter(({ id }) => id !== counselor.id);
      return selected.length < COUNSELOR_COMPARISON_LIMIT ? [...selected, counselor] : selected;
    });
  };
  const alive = useCatalogAlive();
  const recordSearchRef = useRef(recordSearch);
  recordSearchRef.current = recordSearch;
  const historyRequest = useRef<{ key: string; promise: Promise<CatalogMutationResult> } | null>(
    null,
  );
  useEffect(() => {
    setQuery(search.query);
  }, [search.query]);
  // URL entry is the common path for the home form, shared links, history links and this form.
  // Reuse one request on StrictMode setup replay; its active subscriber still handles the result.
  useEffect(() => {
    setHistoryError("");
    if (!actorId || authLoading || authError || !search.query) {
      historyRequest.current = null;
      return;
    }
    const key = `${actorId}:${search.query}`;
    if (historyRequest.current?.key !== key) {
      historyRequest.current = {
        key,
        promise: recordSearchRef.current({ data: { query: search.query } }),
      };
    }
    let active = true;
    void historyRequest.current.promise
      .then((saved) => {
        if (!active || !alive.current) return;
        if (saved.actorId !== actorId) throw new Error("account_changed");
        announceCommunityChange();
      })
      .catch(() => {
        if (active && alive.current)
          setHistoryError("검색은 진행했지만 최근 검색어를 저장하지 못했어요.");
      });
    return () => {
      active = false;
    };
  }, [actorId, authLoading, authError, search.query, alive]);
  const change = (patch: CatalogQuery) => {
    const next = catalogFilterChange(search, patch);
    if (next.consulted && (!actorId || authError)) {
      void navigate({ to: "/login", search: { redirectTo: consultedCatalogReturn(next) } });
      return;
    }
    void navigate({
      to: "/counselors",
      search: { ...next, ...discoveryFilterChange(discovery, search, next) },
    });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    change({ query: query.trim() });
  };
  const regions = data?.regions ?? [];
  const concerns = data?.concerns ?? [];
  return (
    <>
      <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 space-y-2">
          <span className="text-sm font-medium">상담사·지역·고민 검색</span>
          <input
            className={catalogFieldClass}
            ref={searchInput}
            value={query}
            maxLength={80}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="이름이나 고민을 입력해주세요"
          />
        </label>
        <Button variant="gold" type="submit">
          검색
        </Button>
        <Button variant="outline" asChild>
          <Link
            to="/search"
            search={parseSearchNavigation({ ...search, query, group: "all", page: 1 })}
          >
            통합검색에서 찾기
          </Link>
        </Button>
      </form>
      {historyError && (
        <p role="status" className="text-sm text-muted-foreground">
          {historyError}
        </p>
      )}
      <section
        aria-label="상담사 검색 조건"
        className="space-y-3 rounded-xl border border-gold/20 bg-card/40 p-3 sm:p-4"
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <label className="space-y-2 text-sm">
            활동 지역
            <select
              className={catalogFieldClass}
              value={search.region}
              onChange={(event) => change({ region: event.target.value })}
            >
              <option value="">전체 지역</option>
              {search.region && !regions.includes(search.region) && (
                <option value={search.region}>{search.region}</option>
              )}
              {regions.map((region) => (
                <option key={region} value={region}>
                  {region}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-2 text-sm">
            고민 주제
            <select
              className={catalogFieldClass}
              value={search.concern}
              onChange={(event) => change({ concern: event.target.value })}
            >
              <option value="">전체 고민</option>
              {search.concern && !concerns.includes(search.concern) && (
                <option value={search.concern}>{search.concern}</option>
              )}
              {concerns.map((concern) => (
                <option key={concern} value={concern}>
                  {concern}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-2 text-sm">
            상담 분야
            <select
              className={catalogFieldClass}
              value={search.field}
              onChange={(event) =>
                change({ field: event.target.value === "tarot" ? "tarot" : "all" })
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
          <label className="space-y-2 text-sm">
            이용 방식
            <select
              className={catalogFieldClass}
              value={search.method}
              onChange={(event) =>
                change({ method: event.target.value === "booking" ? "booking" : "all" })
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
          <label className="space-y-2 text-sm">
            정렬
            <select
              className={catalogFieldClass}
              value={search.sort}
              onChange={(event) => change({ sort: event.target.value as CatalogSort })}
            >
              <option value="name">이름순</option>
              <option value="newest">신규 등록순</option>
              <option value="price_asc">낮은 가격순</option>
              <option value="reviews">후기 많은순</option>
              <option value="rating">평점순</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!search.consulted}
              disabled={authLoading}
              onChange={(event) => change({ consulted: event.target.checked })}
            />
            내가 상담한 선생님
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={search.coupons}
              onChange={(event) => change({ coupons: event.target.checked })}
            />
            쿠폰
          </label>
          {(search.noteSupport || data?.noteFilterAvailable === true) && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                ref={noteFilterRef}
                checked={!!search.noteSupport}
                onChange={(event) => {
                  noteFocusAfterChange.current = event.target.checked;
                  change({ noteSupport: event.target.checked });
                }}
              />
              상담노트 지원
            </label>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={search.online}
              onChange={(event) => change({ online: event.target.checked })}
            />
            접속 중인 선생님
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={search.today}
              onChange={(event) => change({ today: event.target.checked })}
            />
            오늘 예약 가능
          </label>
          <Button
            type="button"
            ref={resetFiltersRef}
            variant="outlineGold"
            size="sm"
            onClick={() => {
              setQuery("");
              const next = normalizeCatalogSearch({});
              void navigate({
                to: "/counselors",
                search: { ...next, ...discoveryFilterChange(discovery, search, next) },
              });
            }}
          >
            초기화
          </Button>
        </div>
        <details className="text-xs leading-relaxed text-muted-foreground">
          <summary className="cursor-pointer py-2">접속·지역 기준</summary>
          <p>
            지역은 상담사가 등록한 활동 지역이에요. 접속 중이어도 바로 상담할 수 있는 것은 아니에요.
            예약 화면에서 시간을 확인해 주세요.
          </p>
        </details>
      </section>
      {search.consulted && (
        <p className="text-xs text-muted-foreground">
          이 계정으로 완료한 일반 예약 상담의 선생님을 보여드려요.
        </p>
      )}
      {search.consulted &&
        (authLoading ? (
          <p role="status">계정을 확인하고 있어요.</p>
        ) : (
          (!actorId || authError) && (
            <Button variant="outlineGold" asChild>
              <Link to="/login" search={{ redirectTo: consultedCatalogReturn(search) }}>
                로그인하고 확인
              </Link>
            </Button>
          )
        ))}
      {result.loading && <p role="status">검색 결과를 불러오고 있어요.</p>}
      {result.error && <CatalogFailure message={result.error} retry={result.reload} />}
      {search.consulted && result.error && (
        <Button variant="outlineGold" asChild>
          <Link to="/login" search={{ redirectTo: consultedCatalogReturn(search) }}>
            로그인하고 확인
          </Link>
        </Button>
      )}
      <CounselorComparison
        selected={comparison}
        search={{ ...search, ...discovery }}
        hasResults={!!data?.items.length}
        onRemove={(id) =>
          setComparison((selected) => selected.filter((counselor) => counselor.id !== id))
        }
        onClear={() => setComparison([])}
        focusSearch={() => searchInput.current?.focus()}
      />
      {data && (
        <section aria-label="상담사 검색 결과" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p aria-live="polite">
              {search.query && <span>‘{search.query}’ 검색 · </span>}선생님 {data.total}명
            </p>
            <Button variant="outline" size="sm" onClick={result.reload}>
              결과 새로고침
            </Button>
          </div>
          {!data.items.length ? (
            <div className="space-y-3 rounded-2xl border border-dashed p-8 text-center">
              <p>조건에 맞는 선생님이 없습니다.</p>
              <p className="text-sm text-muted-foreground">
                검색어나 조건을 바꾸어 다시 확인해주세요.
              </p>
              {search.page > 1 && (
                <Button variant="outlineGold" onClick={() => change({})}>
                  첫 페이지로
                </Button>
              )}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.items.map((counselor) => {
                const selected = comparison.some(({ id }) => id === counselor.id);
                return (
                  <CounselorCatalogCard
                    key={counselor.id}
                    counselor={counselor}
                    search={search}
                    actions={
                      <Button
                        type="button"
                        variant={selected ? "gold" : "outline"}
                        size="sm"
                        aria-label={`${counselor.name} 비교 선택`}
                        aria-pressed={selected}
                        disabled={!selected && comparison.length >= COUNSELOR_COMPARISON_LIMIT}
                        onClick={() => toggleComparison(counselor)}
                      >
                        비교 선택
                      </Button>
                    }
                  />
                );
              })}
            </div>
          )}
          <nav
            aria-label="상담사 목록 페이지"
            className="flex flex-wrap items-center justify-center gap-3"
          >
            <Button
              variant="outlineGold"
              disabled={search.page <= 1}
              onClick={() =>
                void navigate({
                  to: "/counselors",
                  search: { ...search, ...discovery, page: search.page - 1 },
                })
              }
            >
              이전 페이지
            </Button>
            <span className="text-sm">
              {search.page} / {Math.max(1, Math.ceil(data.total / data.size))} 페이지
            </span>
            <Button
              variant="outlineGold"
              disabled={search.page * data.size >= data.total || search.page >= 1000}
              onClick={() =>
                void navigate({
                  to: "/counselors",
                  search: { ...search, ...discovery, page: search.page + 1 },
                })
              }
            >
              다음 페이지
            </Button>
          </nav>
        </section>
      )}
      <p className="text-sm text-muted-foreground">
        <Link to="/" className="inline-flex min-h-11 items-center underline underline-offset-4">
          홈에서 HOT·TOP 선생님 보기
        </Link>
      </p>
    </>
  );
}
