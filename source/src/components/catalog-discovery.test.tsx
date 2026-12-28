import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import type { CatalogExtensionManagement, CatalogPreferences } from "@/lib/catalog-discovery";
import { discoveryCatalogFilters, type DiscoverySearch } from "@/lib/catalog-discovery-state";
import { catalogManagementNotices } from "@/lib/catalog-management-feedback";
const mocks = vi.hoisted(() => ({
  user: { id: "10000000-0000-4000-8000-000000000001" } as { id: string } | null,
  preferences: vi.fn(),
  savePreferences: vi.fn(),
  popular: vi.fn(),
  record: vi.fn(),
  discovery: vi.fn(),
  extensions: vi.fn(),
  management: vi.fn(),
  saveExtensions: vi.fn(),
  publish: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search,
    params,
  }: {
    children: ReactNode;
    to: string;
    search?: Record<string, unknown>;
    params?: { tarotistId: string };
  }) => (
    <a
      href={
        to.replace("$tarotistId", params?.tarotistId ?? "") +
        (search
          ? "?" +
            new URLSearchParams(
              Object.entries(search)
                .filter(([, v]) => v !== undefined)
                .map(([k, v]) => [k, String(v)]),
            )
          : "")
      }
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/lib/catalog-discovery.functions", () => ({
  getCatalogPreferencesFn: mocks.preferences,
  saveCatalogPreferencesFn: mocks.savePreferences,
  getPopularCatalogTopicsFn: mocks.popular,
  recordCatalogTopicFn: mocks.record,
  listCatalogDiscoveryFn: mocks.discovery,
  getCatalogExtensionsFn: mocks.extensions,
  getCatalogExtensionManagementFn: mocks.management,
  saveCatalogExtensionsFn: mocks.saveExtensions,
  publishCatalogFaqsFn: mocks.publish,
}));
import { CatalogDiscovery, DiscoveryControls } from "./catalog-discovery";
import { CounselorPublicExtensions, ExtensionEditor } from "./counselor-extensions";
const actor = "10000000-0000-4000-8000-000000000001";
const counselor = "20000000-0000-4000-8000-000000000001";
const discoveryCard = {
  id: counselor,
  name: "지역 선생님",
  title: "공개 소개",
  specialty: "타로",
  photoUrl: null,
  price30min: 50000,
  region: "서울",
  fields: ["tarot"],
  methods: ["booking"],
  concernTags: ["진로"],
  styleTags: [],
  presence: "offline",
  todayAvailable: false,
  reviewCount: 0,
  averageRating: null,
  createdAt: "2026-10-01T00:00:00Z",
  matchedConcerns: ["진로"],
  distanceKm: 10,
  area: { code: "seoul", label: "서울" },
  regularRatio: { status: "insufficient_data", percentage: null, days: 365, minimumMembers: 5 },
};
function NavigationFixture({ initialSearch }: { initialSearch: DiscoverySearch }) {
  const [search, setSearch] = useState(initialSearch);
  return (
    <DiscoveryControls
      actorId={null}
      initial={null}
      reloadPreferences={vi.fn()}
      catalog={{
        query: "선생님",
        region: "서울",
        concern: "진로",
        sort: "price_asc",
        coupons: true,
        page: 7,
      }}
      search={search}
      onSearchChange={setSearch}
    />
  );
}
const preferences: CatalogPreferences = { actorId: actor, concerns: ["진로"], revision: 1 };
const settings: CatalogExtensionManagement = {
  actorId: actor,
  counselorId: counselor,
  area: "seoul",
  revision: 1,
  publicationRevision: 0,
  published: false,
  faqs: [{ question: "합성 질문", answer: "합성 답변" }],
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: actor };
  mocks.preferences.mockResolvedValue(preferences);
  mocks.savePreferences.mockImplementation(({ data }) =>
    Promise.resolve({ ...preferences, ...data, revision: data.revision + 1 }),
  );
  mocks.popular.mockResolvedValue({ items: [], days: 7, minimumMembers: 5 });
  mocks.record.mockResolvedValue({ actorId: actor, changed: true });
  mocks.discovery.mockImplementation(({ data }) =>
    Promise.resolve({ items: [], total: 0, page: data.page, size: 6, mode: data.mode }),
  );
  mocks.management.mockResolvedValue(settings);
  mocks.saveExtensions.mockImplementation(({ data }) =>
    Promise.resolve({ ...settings, ...data, revision: data.revision + 1 }),
  );
  mocks.publish.mockImplementation(({ data }) =>
    Promise.resolve({
      ...settings,
      published: data.publish,
      publicationRevision: data.publicationRevision + 1,
    }),
  );
  mocks.extensions.mockResolvedValue({
    counselorId: counselor,
    area: null,
    faqs: [],
    waitingStatus: "not_offered",
    regularRatio: { status: "insufficient_data", percentage: null, days: 365, minimumMembers: 5 },
  });
});
describe("catalog discovery account, consent and draft UI", () => {
  it("keeps popular-topic discovery navigation, authorized recording and refreshed server time together", async () => {
    const snapshot = {
      days: 7,
      minimumMembers: 5,
      items: [{ topic: "가족" }],
      computedAt: "2026-11-02T01:00:00Z",
      windowStart: "2026-10-27",
      windowEnd: "2026-11-02",
      timeZone: "Asia/Seoul",
    };
    mocks.popular.mockResolvedValue(snapshot);
    const onSearchChange = vi.fn();
    render(
      <DiscoveryControls
        actorId={actor}
        initial={preferences}
        reloadPreferences={vi.fn()}
        onSearchChange={onSearchChange}
        catalog={{ query: "상담", region: "서울", sort: "rating", page: 4 }}
      />,
    );
    const popular = screen.getByRole("region", { name: "최근 인기 고민" });
    fireEvent.click(await within(popular).findByRole("button", { name: "1위 가족" }));
    expect(onSearchChange).toHaveBeenCalledWith(
      expect.objectContaining({
        discoveryMode: "concerns",
        discoveryConcerns: "가족",
        discoveryPage: 1,
      }),
    );
    await waitFor(() =>
      expect(mocks.record).toHaveBeenCalledExactlyOnceWith({ data: { topic: "가족" } }),
    );
    await waitFor(() => expect(mocks.popular).toHaveBeenCalledTimes(2));
    expect(popular.querySelector("time")).toHaveAttribute("datetime", snapshot.computedAt);
    expect(screen.getByRole("checkbox", { name: "가족" })).toBeChecked();
  });
  it("synchronizes explicit empty history selections while retaining initial saved preferences", async () => {
    const navigation = vi.fn();
    const controls = (search: DiscoverySearch) => (
      <DiscoveryControls
        actorId={actor}
        initial={preferences}
        reloadPreferences={vi.fn()}
        search={search}
        onSearchChange={navigation}
      />
    );
    const view = render(controls({}));
    expect(screen.getByRole("checkbox", { name: "진로" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "진로" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "가족" }));
    fireEvent.click(screen.getByRole("button", { name: "추천 보기" }));
    const family = navigation.mock.calls.at(-1)![0] as DiscoverySearch;
    view.rerender(controls(family));
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ mode: "concerns", concerns: ["가족"] }),
      }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "가족" }));
    fireEvent.click(screen.getByText("지역·재상담으로 찾기"));
    fireEvent.change(screen.getByRole("combobox", { name: "위치 동의 없이 기준 지역 선택" }), {
      target: { value: "busan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "지역 거리 가까운순" }));
    const emptyNearby = navigation.mock.calls.at(-1)![0] as DiscoverySearch;
    expect(emptyNearby.discoveryConcerns).toBeUndefined();
    view.rerender(controls(emptyNearby));
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ mode: "nearby", concerns: [] }),
      }),
    );
    view.rerender(controls(family));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "가족" })).toBeChecked());
    view.rerender(controls(emptyNearby));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "가족" })).not.toBeChecked());
    expect(screen.getByRole("checkbox", { name: "진로" })).not.toBeChecked();
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ mode: "nearby", concerns: [] }),
      }),
    );
    expect(mocks.savePreferences).not.toHaveBeenCalled();
  });
  it("returns anonymous preference login to its public catalog and discovery selections", async () => {
    render(
      <DiscoveryControls
        actorId={null}
        initial={null}
        reloadPreferences={vi.fn()}
        catalog={{ query: "선생님", region: "서울", sort: "reviews", page: 3 }}
        search={{ discoveryMode: "nearby", discoveryArea: "busan", discoveryPage: 2 }}
      />,
    );
    const login = new URL(
      screen
        .getByRole("link", { name: "로그인하면 선호를 저장할 수 있어요" })
        .getAttribute("href")!,
      "https://local.invalid",
    );
    expect(login.pathname).toBe("/login");
    const returned = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(returned.pathname).toBe("/counselors");
    expect(Object.fromEntries(returned.searchParams)).toMatchObject({
      query: "선생님",
      region: "서울",
      sort: "reviews",
      page: "3",
      discoveryMode: "nearby",
      discoveryArea: "busan",
      discoveryPage: "2",
    });
    expect(returned.search).not.toMatch(/origin|latitude|longitude|consent/);
    await screen.findByTestId("catalog-discovery-results");
  });
  it("restores public discovery pages, forwards upper catalog filters and carries only safe context into detail", async () => {
    mocks.discovery.mockImplementation(({ data }) =>
      Promise.resolve({
        items: [discoveryCard],
        total: 7,
        page: data.page,
        size: 6,
        mode: data.mode,
      }),
    );
    render(
      <NavigationFixture
        initialSearch={{ discoveryMode: "nearby", discoveryArea: "seoul", discoveryPage: 2 }}
      />,
    );
    await screen.findByTestId("catalog-discovery-results");
    expect(mocks.discovery).toHaveBeenLastCalledWith({
      data: {
        mode: "nearby",
        concerns: [],
        origin: { latitude: 37.6, longitude: 127 },
        page: 2,
        catalog: discoveryCatalogFilters({
          query: "선생님",
          region: "서울",
          concern: "진로",
          sort: "price_asc",
          coupons: true,
        }),
      },
    });
    expect(screen.getByRole("combobox", { name: "위치 동의 없이 기준 지역 선택" })).toHaveValue(
      "seoul",
    );
    const link = new URL(
      screen.getByRole("link", { name: "상세 보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(link.pathname).toBe(`/counselors/${counselor}`);
    expect(Object.fromEntries(link.searchParams)).toMatchObject({
      query: "선생님",
      region: "서울",
      concern: "진로",
      sort: "price_asc",
      coupons: "true",
      discoveryMode: "nearby",
      discoveryArea: "seoul",
      discoveryPage: "2",
    });
    expect(link.search).not.toMatch(/latitude|longitude|origin|37\.6|127/);
    expect(document.getElementById(`discovery-counselor-${counselor}`)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "위치 동의 없이 기준 지역 선택" }), {
      target: { value: "busan" },
    });
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ page: 1, origin: { latitude: 35.2, longitude: 129.1 } }),
      }),
    );
    expect(screen.getByRole("combobox", { name: "위치 동의 없이 기준 지역 선택" })).toHaveValue(
      "busan",
    );
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ page: 2, origin: { latitude: 35.2, longitude: 129.1 } }),
      }),
    );
  });
  it("does not restore device location or consent from return navigation", async () => {
    const position = vi.fn((success: PositionCallback) =>
      success({ coords: { latitude: 37.56654, longitude: 126.97811 } } as GeolocationPosition),
    );
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: position },
    });
    const navigation = vi.fn();
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const view = render(
      <DiscoveryControls
        actorId={null}
        initial={null}
        reloadPreferences={vi.fn()}
        onSearchChange={navigation}
      />,
    );
    fireEvent.click(screen.getByText("지역·재상담으로 찾기"));
    fireEvent.click(screen.getByRole("checkbox", { name: /현재 위치를 대략적인 지역/ }));
    fireEvent.click(screen.getByRole("button", { name: "현재 위치 사용" }));
    fireEvent.click(screen.getByRole("button", { name: "지역 거리 가까운순" }));
    await waitFor(() => expect(mocks.discovery).toHaveBeenCalled());
    const returned = navigation.mock.calls.at(-1)![0] as DiscoverySearch;
    expect(JSON.stringify(returned)).not.toMatch(/latitude|longitude|origin|37\.6|127|consent/);
    expect(storage).not.toHaveBeenCalled();
    view.unmount();
    mocks.discovery.mockClear();
    render(
      <DiscoveryControls
        actorId={null}
        initial={null}
        reloadPreferences={vi.fn()}
        search={returned}
      />,
    );
    expect(screen.getByRole("checkbox", { name: /현재 위치를 대략적인 지역/ })).not.toBeChecked();
    expect(
      screen.getByText("기준 지역을 선택하거나 현재 위치를 다시 확인해주세요."),
    ).toBeInTheDocument();
    await screen.findByText("아직 인기 주제가 없어요.");
    expect(mocks.discovery).not.toHaveBeenCalled();
    expect(position).toHaveBeenCalledTimes(1);
    storage.mockRestore();
  });
  it("keeps a withdrawn location's late result hidden", async () => {
    let finish!: (data: unknown) => void;
    mocks.discovery.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <NavigationFixture
        initialSearch={{ discoveryMode: "nearby", discoveryArea: "seoul", discoveryPage: 1 }}
      />,
    );
    await waitFor(() => expect(mocks.discovery).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "위치 사용 해제" }));
    await act(async () =>
      finish({ items: [discoveryCard], total: 1, page: 1, size: 6, mode: "nearby" }),
    );
    expect(screen.queryByTestId("catalog-discovery-results")).not.toBeInTheDocument();
    expect(screen.queryByText("지역 선생님")).not.toBeInTheDocument();
  });
  it("connects only selected concerns to their exact community search without saving preferences", async () => {
    render(<DiscoveryControls actorId={null} initial={null} reloadPreferences={vi.fn()} />);
    expect(
      screen.queryByRole("navigation", { name: "선택한 고민 이야기" }),
    ).not.toBeInTheDocument();
    for (const concern of ["연애", "관계", "진로", "가족", "금전", "마음"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: concern }));
      const link = screen.getByRole("link", { name: `${concern} 글` });
      const url = new URL(link.getAttribute("href")!, "https://local.invalid");
      expect(url.pathname).toBe("/community");
      expect([...url.searchParams.entries()]).toEqual([["query", concern]]);
    }
    fireEvent.click(screen.getByRole("checkbox", { name: "관계" }));
    expect(screen.queryByRole("link", { name: "관계 글" })).not.toBeInTheDocument();
    expect(mocks.savePreferences).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
    await screen.findByText("아직 인기 주제가 없어요.");
  });
  it("CAT-UI-PREFERENCE: reloads saved choices and matches recommendation requests to selected topics", async () => {
    render(<CatalogDiscovery />);
    expect(await screen.findByRole("checkbox", { name: "진로" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "가족" }));
    mocks.preferences.mockResolvedValue({
      ...preferences,
      concerns: ["진로", "가족"],
      revision: 2,
    });
    fireEvent.click(screen.getByTestId("catalog-preferences-save"));
    await screen.findByText("저장했어요.");
    expect(mocks.savePreferences).toHaveBeenCalledWith({
      data: { concerns: ["진로", "가족"], revision: 1 },
    });
    fireEvent.click(screen.getByTestId("catalog-discover-concerns"));
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenCalledWith({
        data: {
          mode: "concerns",
          concerns: ["진로", "가족"],
          origin: null,
          page: 1,
          catalog: discoveryCatalogFilters({}),
        },
      }),
    );
    expect(mocks.record).toHaveBeenCalledTimes(2);
    expect(screen.getByText("아직 인기 주제가 없어요.")).toBeInTheDocument();
  });
  it("CAT-UI-ACCOUNT: hides previous saved choices immediately and ignores an old late save after switching accounts", async () => {
    let complete!: (value: CatalogPreferences) => void;
    mocks.savePreferences.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = render(<CatalogDiscovery />);
    await screen.findByRole("checkbox", { name: "진로" });
    fireEvent.click(screen.getByTestId("catalog-preferences-save"));
    mocks.user = { id: "10000000-0000-4000-8000-000000000002" };
    mocks.preferences.mockResolvedValue({ actorId: mocks.user.id, concerns: [], revision: 0 });
    view.rerender(<CatalogDiscovery />);
    expect(screen.queryByRole("checkbox", { name: "진로" })).toBeNull();
    await screen.findByRole("checkbox", { name: "진로" });
    await act(async () => complete({ ...preferences, revision: 2 }));
    expect(screen.getByRole("checkbox", { name: "진로" })).not.toBeChecked();
    expect(screen.queryByText("저장했어요.")).toBeNull();
  });
  it("CAT-UI-GEO: requires explicit consent, sends rounded POST input only, and clears it on withdrawal", async () => {
    const locate = vi.fn((success: PositionCallback) =>
      success({ coords: { latitude: 37.56654, longitude: 126.97811 } } as GeolocationPosition),
    );
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: locate },
    });
    render(<DiscoveryControls actorId={null} initial={null} reloadPreferences={vi.fn()} />);
    expect(screen.getByRole("button", { name: "현재 위치 사용", hidden: true })).toBeDisabled();
    fireEvent.click(screen.getByText("지역·재상담으로 찾기"));
    fireEvent.click(screen.getByRole("checkbox", { name: /현재 위치를 대략적인 지역/ }));
    fireEvent.click(screen.getByRole("button", { name: "현재 위치 사용" }));
    fireEvent.click(screen.getByRole("button", { name: "지역 거리 가까운순" }));
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenCalledWith({
        data: {
          mode: "nearby",
          concerns: [],
          origin: { latitude: 37.6, longitude: 127 },
          page: 1,
          catalog: discoveryCatalogFilters({}),
        },
      }),
    );
    expect(mocks.savePreferences).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain("37.");
    fireEvent.click(screen.getByRole("button", { name: "위치 사용 해제" }));
    fireEvent.click(screen.getByRole("button", { name: "지역 거리 가까운순" }));
    expect(await screen.findByText(/현재 위치 사용에 동의하거나/)).toBeInTheDocument();
  });
  it("CAT-UI-GEO-DENIED: preserves a manual region fallback and rejects late location after withdrawing consent", async () => {
    let success!: PositionCallback;
    let failure!: PositionErrorCallback;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback, fail: PositionErrorCallback) => {
          success = ok;
          failure = fail;
        },
      },
    });
    render(<DiscoveryControls actorId={null} initial={null} reloadPreferences={vi.fn()} />);
    fireEvent.click(screen.getByText("지역·재상담으로 찾기"));
    fireEvent.click(screen.getByRole("checkbox", { name: /현재 위치를 대략적인 지역/ }));
    fireEvent.click(screen.getByRole("button", { name: "현재 위치 사용" }));
    act(() => failure({ code: 1 } as GeolocationPositionError));
    expect(screen.getByText(/위치 권한이 없거나 조회하지 못했습니다/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "위치 동의 없이 기준 지역 선택" }), {
      target: { value: "busan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "지역 거리 가까운순" }));
    await waitFor(() =>
      expect(mocks.discovery).toHaveBeenLastCalledWith({
        data: {
          mode: "nearby",
          concerns: [],
          origin: { latitude: 35.2, longitude: 129.1 },
          page: 1,
          catalog: discoveryCatalogFilters({}),
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "현재 위치 사용" }));
    fireEvent.click(screen.getByRole("button", { name: "위치 사용 해제" }));
    act(() =>
      success({ coords: { latitude: 37.56654, longitude: 126.97811 } } as GeolocationPosition),
    );
    fireEvent.click(screen.getByRole("button", { name: "지역 거리 가까운순" }));
    expect(screen.getByText(/현재 위치 사용에 동의하거나/)).toBeInTheDocument();
  });
  it("CAT-UI-FAQ: preserves draft on failure and requires successful save before publish with both revisions", async () => {
    render(<ExtensionEditor initial={settings} reload={vi.fn()} />);
    fireEvent.change(screen.getByTestId("counselor-faq-answer-0"), {
      target: { value: "바꾼 답변" },
    });
    expect(screen.getByTestId("counselor-faq-publish")).toBeDisabled();
    mocks.saveExtensions.mockRejectedValueOnce(new Error(catalogManagementNotices.invalid));
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    await screen.findByText(catalogManagementNotices.invalid);
    expect(screen.getByTestId("counselor-faq-answer-0")).toHaveValue("바꾼 답변");
    mocks.management.mockResolvedValue({
      ...settings,
      revision: 2,
      faqs: [{ question: "합성 질문", answer: "바꾼 답변" }],
    });
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    await screen.findByText(/저장했어요. FAQ를 공개하려면/);
    fireEvent.click(screen.getByTestId("counselor-faq-publish"));
    await waitFor(() =>
      expect(mocks.publish).toHaveBeenCalledWith({
        data: { counselorId: counselor, revision: 2, publicationRevision: 0, publish: true },
      }),
    );
  });
  it("CAT-UI-PUBLIC: links live availability and counselor-specific reservations separately and renders FAQ as text", async () => {
    mocks.extensions.mockResolvedValue({
      counselorId: counselor,
      area: null,
      faqs: [{ question: "공개 질문", answer: "<script>unsafe()</script>" }],
      waitingStatus: "not_offered",
      regularRatio: { status: "insufficient_data", percentage: null, days: 365, minimumMembers: 5 },
    });
    const { container } = render(<CounselorPublicExtensions counselorId={counselor} />);
    await screen.findByText("공개 질문");
    expect(screen.getByText("<script>unsafe()</script>")).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(/공개 집계 기준을 충족하는 데이터가 아직/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("지역·재상담 기준"));
    expect(screen.getByRole("link", { name: "실시간 상담" })).toHaveAttribute("href", "/instant");
    expect(screen.getByRole("link", { name: "예약 시간 확인" })).toHaveAttribute(
      "href",
      "/consult?tarotistId=" + counselor,
    );
  });
});
