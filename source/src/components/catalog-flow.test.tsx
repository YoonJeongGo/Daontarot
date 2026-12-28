import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
import { defaultParseSearch } from "@tanstack/router-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CatalogManagement,
  CatalogQuery,
  CounselorLibrary as Library,
  CounselorProfile,
} from "@/lib/catalog.types";
import type { DiscoverySearch } from "@/lib/catalog-discovery-state";
import { catalogManagementNotices } from "@/lib/catalog-management-feedback";
import type { ConsultSearch } from "@/lib/consult-navigation";

const mocks = vi.hoisted(() => ({
  user: { id: "10000000-0000-4000-8000-000000000001" } as { id: string } | null,
  search: {} as CatalogQuery &
    Omit<ConsultSearch, "homeRank"> &
    DiscoverySearch & { searchGroup?: "all" | "counselors"; homeRank?: unknown },
  params: { tarotistId: "20000000-0000-4000-8000-000000000001" },
  hash: "",
  navigate: vi.fn(),
  list: vi.fn(),
  listConsulted: vi.fn(),
  discovery: vi.fn(),
  authLoading: false,
  authError: null as string | null,
  profile: vi.fn(),
  desk: vi.fn(),
  library: vi.fn(),
  favorite: vi.fn(),
  view: vi.fn(),
  recordSearch: vi.fn(),
  deleteSearch: vi.fn(),
  deleteViews: vi.fn(),
  management: vi.fn(),
  save: vi.fn(),
  newsList: vi.fn(),
  couponsList: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useSearch: () => mocks.search,
    useParams: () => mocks.params,
  }),
  Link: ({
    to,
    params,
    search,
    hash,
    children,
    ...props
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    hash?: string;
    children?: ReactNode;
  }) => (
    <a
      {...props}
      href={
        (params
          ? Object.entries(params).reduce(
              (path, [key, value]) => path.replace(`$${key}`, value),
              to,
            )
          : to) +
        (search
          ? `?${new URLSearchParams(Object.entries(search).map(([key, value]) => [key, String(value)]))}`
          : "") +
        (hash ? `#${hash}` : "")
      }
    >
      {children}
    </a>
  ),
  useNavigate: () => mocks.navigate,
  useBlocker: vi.fn(),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string; searchStr: string; hash: string } }) => unknown;
  }) =>
    select({
      location: {
        pathname: `/counselors/${mocks.params.tarotistId}`,
        searchStr: "",
        hash: mocks.hash,
      },
    }),
  useMatch: () => null,
  Outlet: () => null,
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mocks.user, loading: mocks.authLoading, error: mocks.authError }),
}));
vi.mock("@/lib/instant-consult", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instant-consult")>()),
  syncDesk: mocks.desk,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
// These independent follow-up panels have their own account/publication regressions.
vi.mock("@/components/catalog-discovery", () => ({ CatalogDiscovery: mocks.discovery }));
vi.mock("@/components/counselor-publication", () => ({ CounselorPublicationStatus: () => null }));
vi.mock("@/components/counselor-subscriptions", () => ({
  CounselorSubscriptionActions: ({ returnPath }: { returnPath?: string }) => (
    <div data-testid="subscription-login-return" data-return-path={returnPath} />
  ),
}));
// The detail page renders its real public-news preview, with only the server boundary mocked.
vi.mock("@/lib/news.functions", () => ({ listNewsFn: mocks.newsList }));
// Keep the real public coupon panel; isolate its server boundary like news.
vi.mock("@/lib/counselor-coupons.functions", () => ({
  counselorCouponListFn: mocks.couponsList,
}));
vi.mock("@/lib/benefits.functions", () => ({
  benefitDashboardFn: vi.fn(),
  benefitExchangeFn: vi.fn(),
}));
vi.mock("@/components/counselor-extensions", () => ({
  CounselorExtensionManager: () => null,
  CounselorPublicExtensions: () => null,
}));
vi.mock("@/components/tarotist-reviews", () => ({
  TarotistReviews: ({ tarotistId }: { tarotistId: string }) => (
    <div data-testid="public-reviews">{tarotistId}</div>
  ),
}));
vi.mock("@/lib/catalog.functions", () => ({
  listCounselorsFn: mocks.list,
  getCounselorProfileFn: mocks.profile,
  getMyCounselorLibraryFn: mocks.library,
  setCounselorFavoriteFn: mocks.favorite,
  recordCounselorViewFn: mocks.view,
  recordCatalogSearchFn: mocks.recordSearch,
  deleteCatalogSearchFn: mocks.deleteSearch,
  deleteCounselorViewsFn: mocks.deleteViews,
  getCatalogManagementFn: mocks.management,
  saveCounselorProfileFn: mocks.save,
}));
vi.mock("@/lib/review-library.functions", () => ({
  getCounselorReviewStylesFn: async () => ({
    all: 0,
    styles: { 차분한: 0, 직설적인: 0, 공감하는: 0, 구체적인: 0 },
  }),
}));
vi.mock("@/lib/link-moderation.functions", () => ({
  linkReportFn: vi.fn(),
  linkMyReportsFn: vi.fn(),
}));
vi.mock("@/lib/catalog-consulted.functions", () => ({
  listConsultedCounselorsFn: mocks.listConsulted,
}));

import { CounselorLibrary } from "./counselor-library";
import {
  CounselorDetailPage,
  CounselorPrivateActions,
  CounselorProfileContent,
} from "@/routes/counselors.$tarotistId";
import { CounselorProfileEditor, CounselorProfileManagementPage } from "@/routes/counselor-profile";
import { CounselorsPage } from "@/routes/counselors";
import { normalizeCatalogSearch } from "@/lib/catalog-ui-state";

const actorId = "10000000-0000-4000-8000-000000000001";
const otherActor = "10000000-0000-4000-8000-000000000002";
const counselorId = "20000000-0000-4000-8000-000000000001";
const searchId = "30000000-0000-4000-8000-000000000001";
const profile: CounselorProfile = {
  id: counselorId,
  name: "합성 선생님",
  title: "타로 상담",
  specialty: "진로",
  photoUrl: null,
  price30min: 30000,
  region: "서울",
  fields: ["tarot"],
  methods: ["booking"],
  concernTags: ["진로"],
  styleTags: ["차분한"],
  presence: "offline",
  todayAvailable: false,
  reviewCount: 0,
  averageRating: null,
  createdAt: "2026-10-01T00:00:00Z",
  introduction: "공개 소개",
  cases: [],
  blogLinks: [],
  updatedAt: null,
};
function library(patch: Partial<Library> = {}): Library {
  return { actorId, favorites: [], recentViews: [], recentSearches: [], ...patch };
}
function management(
  patch: Partial<NonNullable<CatalogManagement["selected"]>> = {},
): CatalogManagement {
  return {
    actorId,
    isAdmin: false,
    counselors: [{ id: counselorId, name: profile.name }],
    selected: {
      ...profile,
      blogLinks: profile.blogLinks.map((link) => ({
        ...link,
        hidden: false,
        moderationRevision: 0,
      })),
      revision: 1,
      ...patch,
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user = { id: actorId };
  mocks.authLoading = false;
  mocks.authError = null;
  mocks.hash = "";
  mocks.discovery.mockReturnValue(null);
  mocks.listConsulted.mockResolvedValue({
    actorId,
    items: [profile],
    total: 1,
    page: 1,
    size: 12,
    regions: ["서울"],
    concerns: ["진로"],
  });
  mocks.search = normalizeCatalogSearch({});
  mocks.library.mockResolvedValue(library());
  mocks.favorite.mockResolvedValue({ actorId, changed: true });
  mocks.view.mockResolvedValue({ actorId, changed: true });
  mocks.recordSearch.mockResolvedValue({ actorId, changed: true });
  mocks.deleteSearch.mockResolvedValue({ actorId, changed: true });
  mocks.deleteViews.mockResolvedValue({ actorId, changed: true });
  mocks.profile.mockResolvedValue(profile);
  mocks.desk.mockResolvedValue({ actorId, offers: [], items: [] });
  mocks.management.mockResolvedValue(management());
  mocks.save.mockResolvedValue(management({ revision: 2 }));
  mocks.newsList.mockResolvedValue({ items: [], total: 0, page: 1, size: 10 });
  mocks.couponsList.mockResolvedValue({ items: [], serverNow: "2026-10-30T00:00:00Z" });
  mocks.list.mockResolvedValue({
    items: [profile],
    total: 1,
    page: 1,
    size: 12,
    regions: ["서울", "부산"],
    concerns: ["진로", "연애"],
  });
});

describe("profile consultation choices", () => {
  const offer = { id: counselorId, price: 30000, online: true, free: true, waiting: 2 };
  it("routes restricted customers to their own notice even when this teacher is available", async () => {
    mocks.desk.mockResolvedValue({
      actorId,
      offers: [offer],
      items: [],
      discipline: { activeUntil: "2027-01-08T04:00:00Z" },
    });
    render(<CounselorDetailPage />);
    expect(await screen.findByRole("link", { name: "신청 제한 안내" })).toHaveAttribute(
      "href",
      "/instant?counselorId=" + counselorId,
    );
    expect(screen.getByRole("link", { name: "예약 시간 보기" })).toHaveClass("bg-gold-gradient");
    expect(screen.queryByRole("link", { name: "실시간 상담 신청" })).toBeNull();
  });
  it("keeps a guest's selected teacher and does not equate presence with an open desk", async () => {
    mocks.user = null;
    mocks.profile.mockResolvedValue({ ...profile, presence: "online", todayAvailable: true });
    render(<CounselorDetailPage />);
    expect(await screen.findByRole("link", { name: "실시간 접수 확인" })).toHaveAttribute(
      "href",
      "/instant?counselorId=" + counselorId,
    );
    expect(screen.queryByText(/실시간 접수 중/)).toBeNull();
    expect(mocks.desk).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "문의 목적" }), {
      target: { value: "booking_availability" },
    });
    expect(screen.getByRole("link", { name: "문의하기" })).toHaveAttribute(
      "href",
      "/messages?counselorId=" + counselorId + "&purpose=booking_availability",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "채팅 상담 15분 가능 여부 묻기" }));
    fireEvent.change(screen.getByRole("combobox", { name: "희망 인원" }), {
      target: { value: "2" },
    });
    expect(screen.getByRole("link", { name: "문의하기" })).toHaveAttribute(
      "href",
      "/messages?counselorId=" + counselorId + "&purpose=booking_availability&chat15Party=2",
    );
    fireEvent.change(screen.getByRole("combobox", { name: "문의 목적" }), {
      target: { value: "usage" },
    });
    expect(screen.getByRole("link", { name: "문의하기" })).toHaveAttribute(
      "href",
      "/messages?counselorId=" + counselorId + "&purpose=usage",
    );
  });
  it("promotes only verified requests and never replaces a returning date or party size", async () => {
    mocks.search = { partySize: 3, date: "2027-01-08", time: "17:30" };
    mocks.desk.mockResolvedValue({ actorId, offers: [offer], items: [] });
    render(<CounselorDetailPage />);
    expect(await screen.findByRole("link", { name: "실시간 상담 신청" })).toHaveAttribute(
      "href",
      "/instant?counselorId=" + counselorId,
    );
    expect(screen.getByText(/실시간 접수 중 · 대기 2명/)).toBeVisible();
    expect(screen.getByText(/선택한 예약 조건 · 2027-01-08 · 17:30 · 3명/)).toBeVisible();
    expect(screen.getByRole("link", { name: "예약 시간 보기" })).toHaveClass("bg-gold-gradient");
    expect(mocks.desk).toHaveBeenCalledWith(
      actorId,
      counselorId,
      expect.any(String),
      { action: "list" },
      expect.any(AbortSignal),
    );
    mocks.desk.mockResolvedValue({ actorId, offers: [{ ...offer, free: false }], items: [] });
    fireEvent.focus(window);
    expect(await screen.findByRole("link", { name: "다른 선생님 보기" })).toHaveAttribute(
      "href",
      "/instant",
    );
    expect(screen.queryByRole("link", { name: "실시간 상담 신청" })).toBeNull();
  });
  it.each([
    ["queued", "내 대기 순서 보기", "/instant"],
    ["pending_payment", "입금 안내 · 보고", "/payments/checkout?bookingId=" + searchId],
    ["confirmed", "상담방 입장", "/consult-room/" + searchId],
  ])(
    "shows the next step for an existing %s request on this profile",
    async (state, label, href) => {
      mocks.desk.mockResolvedValue({
        actorId,
        offers: [],
        items: [{ counselorId, bookingId: searchId, price: 30000, state }],
      });
      render(<CounselorDetailPage />);
      expect(await screen.findByRole("link", { name: label })).toHaveAttribute("href", href);
      expect(screen.queryByRole("link", { name: "실시간 상담 신청" })).toBeNull();
    },
  );
  it("drops stale offers when the viewer switches accounts", async () => {
    const pending = deferred<unknown>();
    mocks.desk.mockReturnValueOnce(pending.promise);
    const view = render(<CounselorDetailPage />);
    await waitFor(() => expect(mocks.desk).toHaveBeenCalledOnce());
    mocks.user = null;
    view.rerender(<CounselorDetailPage />);
    await act(async () => pending.resolve({ actorId, offers: [offer], items: [] }));
    expect(screen.queryByRole("link", { name: "실시간 상담 신청" })).toBeNull();
    expect(screen.getByRole("link", { name: "실시간 접수 확인" })).toBeVisible();
  });
});
describe("public vacation detail and catalog flow", () => {
  it("offers note support only when available and keeps that condition on navigation to the profile", async () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({ noteSupport: true, region: "서울", page: 2 });
    mocks.list.mockResolvedValue({
      items: [{ ...profile, noteSupport: true }],
      total: 13,
      page: 2,
      size: 12,
      regions: ["서울"],
      concerns: [],
      noteFilterAvailable: true,
    });
    render(<CounselorsPage />);
    expect(await screen.findByRole("link", { name: profile.name })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "상담노트 지원" })).toBeChecked();
    expect(screen.getByRole("link", { name: "상세 보기" }).getAttribute("href")).toContain(
      "noteSupport=true",
    );
    expect(mocks.list).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ noteSupport: true, page: 2 }),
    });
  });
  it("opens unified search with the edited text and current counselor filters from the catalog", async () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({
      query: "서울",
      region: "서울",
      noteSupport: true,
      page: 3,
    });
    render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    fireEvent.change(screen.getByRole("textbox", { name: "상담사·지역·고민 검색" }), {
      target: { value: "  진로 & 연애  " },
    });
    const link = screen.getByRole("link", { name: "통합검색에서 찾기" });
    const destination = new URL(link.getAttribute("href")!, "https://local.invalid");
    expect(destination.pathname).toBe("/search");
    expect(Object.fromEntries(destination.searchParams)).toMatchObject({
      query: "진로 & 연애",
      region: "서울",
      noteSupport: "true",
      group: "all",
      page: "1",
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it.each(["123", "true"])(
    "retains the literal %s search string through the installed router's login-return parser",
    async (query) => {
      mocks.user = null;
      mocks.search = normalizeCatalogSearch({ query, page: 2, sort: "reviews" });
      render(<CounselorDetailPage />);
      const target = await screen.findByTestId("subscription-login-return");
      const href = new URL(target.getAttribute("data-return-path")!, "https://local.invalid");
      const parsed = defaultParseSearch(href.search) as Record<string, unknown>;
      expect(parsed.query).toBe(query);
      expect(typeof parsed.query).toBe("string");
      expect(normalizeCatalogSearch(parsed)).toMatchObject({ query, page: 2, sort: "reviews" });
      expect(href.pathname).toBe(`/counselors/${counselorId}`);
    },
  );
  it("keeps ordinary catalog query, page and sort in the interest-alert login return", async () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({
      query: "합성 선생님",
      region: "서울",
      page: 3,
      sort: "reviews",
    });
    render(<CounselorDetailPage />);
    const target = await screen.findByTestId("subscription-login-return");
    const href = new URL(target.getAttribute("data-return-path")!, "https://local.invalid");
    expect(href.pathname).toBe(`/counselors/${counselorId}`);
    expect(href.searchParams.get("query")).toBe("합성 선생님");
    expect(href.searchParams.get("region")).toBe("서울");
    expect(href.searchParams.get("page")).toBe("3");
    expect(href.searchParams.get("sort")).toBe("reviews");
    expect(href.searchParams.has("consulted")).toBe(false);
    expect(href.searchParams.has("searchGroup")).toBe(false);
    expect(href.searchParams.has("discoveryMode")).toBe(false);
  });
  it("restores a requested vacation section after the public read without stealing focus on refresh", async () => {
    mocks.user = null;
    mocks.hash = "vacation";
    const pending = deferred<CounselorProfile>();
    mocks.profile.mockReturnValueOnce(pending.promise);
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const view = render(
      <>
        <header>상단 메뉴</header>
        <CounselorDetailPage />
      </>,
    );
    vi.spyOn(view.container.querySelector("header")!, "getBoundingClientRect").mockReturnValue({
      bottom: 201,
    } as DOMRect);
    expect(document.getElementById("vacation")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("상담사 소개");
    await act(async () => pending.resolve({ ...profile, vacation }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(
      profile.name + " 선생님",
    );
    await waitFor(() => expect(document.getElementById("vacation")).toHaveFocus());
    expect(document.getElementById("vacation")?.style.scrollMarginTop).toBe("max(6rem, 217px)");
    expect(scroll).toHaveBeenCalledOnce();
    fireEvent.focus(window);
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledTimes(2));
    expect(scroll).toHaveBeenCalledOnce();
    scroll.mockRestore();
  });
  const vacation = {
    state: "active" as const,
    startsAt: "2026-11-06T00:00:00Z",
    endsAt: "2026-11-06T01:00:00Z",
    asOf: "2026-11-06T00:30:00Z",
    nextBoundary: "2026-11-06T01:00:00Z",
  };
  it("shows the same public schedule to a guest and links to existing booking/subscription destinations", async () => {
    mocks.user = null;
    mocks.profile.mockResolvedValue({ ...profile, vacation });
    render(<CounselorDetailPage />);
    expect(await screen.findByText("휴가 중")).toBeVisible();
    expect(screen.getByText("2026.11.06 10:00")).toBeVisible();
    expect(screen.getByRole("link", { name: "복귀 알림 보기" })).toHaveAttribute(
      "href",
      "#interest-alerts",
    );
    expect(screen.getByRole("link", { name: "예약 시간 보기" }).getAttribute("href")).toContain(
      `/consult?tarotistId=${counselorId}`,
    );
    expect(mocks.library).not.toHaveBeenCalled();
    expect(mocks.view).not.toHaveBeenCalled();
    expect(mocks.favorite).not.toHaveBeenCalled();
    expect(mocks.profile).toHaveBeenCalledTimes(1);
    mocks.profile.mockRejectedValue(new Error("private read failure"));
    fireEvent.click(screen.getByRole("button", { name: "일정 새로고침" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("휴가 중")).not.toBeInTheDocument();
    expect(screen.queryByText("예정된 휴가가 없어요.")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("상담사 소개");

    mocks.profile.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByText(/공개된 선생님 소개를 불러오지 못했습니다/);
    expect(mocks.profile).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("상담사 소개");

    mocks.profile.mockResolvedValueOnce(profile);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByRole("heading", { name: profile.name + " 선생님", level: 1 });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
  it("gets a public list once without an authenticated per-card vacation call", async () => {
    mocks.user = null;
    mocks.list.mockResolvedValue({
      items: [
        { ...profile, vacation },
        { ...profile, id: "20000000-0000-4000-8000-000000000002", name: "다른 선생님", vacation },
      ],
      total: 2,
      page: 1,
      size: 12,
      regions: [],
      concerns: [],
    });
    render(<CounselorsPage />);
    expect(await screen.findAllByText("휴가 중")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "휴가 일정 보기" })).toHaveLength(2);
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.listConsulted).not.toHaveBeenCalled();
    expect(mocks.library).not.toHaveBeenCalled();
  });
});

describe("private counselor library through caller API mocks", () => {
  it("distinguishes unavailable data from empty data and retries", async () => {
    mocks.library.mockRejectedValueOnce(new Error("unavailable"));
    render(<CounselorLibrary mode="favorites" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("불러오지 못했습니다");
    expect(screen.queryByText("아직 찜한 선생님이 없습니다.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByText("아직 찜한 선생님이 없습니다.")).toBeInTheDocument();
  });
  it("requires explicit clear confirmation and preserves failed deletion data", async () => {
    mocks.library.mockResolvedValue(
      library({
        recentSearches: [{ id: searchId, query: "진로", createdAt: "2026-10-27T00:00:00Z" }],
      }),
    );
    mocks.deleteSearch.mockRejectedValueOnce(new Error("failure"));
    render(<CounselorLibrary mode="searches" />);
    fireEvent.click(await screen.findByRole("button", { name: "최근 검색어 전체 삭제" }));
    expect(mocks.deleteSearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "전체 삭제 확인" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("변경하지 못했어요");
    expect(screen.getByRole("link", { name: "진로" })).toBeInTheDocument();
    mocks.library.mockResolvedValue(library());
    fireEvent.click(screen.getByRole("button", { name: "전체 삭제 확인" }));
    expect(await screen.findByText("저장된 검색어가 없습니다.")).toBeInTheDocument();
    expect(mocks.deleteSearch).toHaveBeenLastCalledWith({ data: { searchId: null } });
  });
  it("deletes only the selected view and locks repeated clicks while saving", async () => {
    const pending = deferred<{ actorId: string; changed: boolean }>();
    mocks.deleteViews.mockReturnValue(pending.promise);
    mocks.library.mockResolvedValue(
      library({ recentViews: [{ counselor: profile, viewedAt: "2026-10-27T00:00:00Z" }] }),
    );
    render(<CounselorLibrary mode="recent" />);
    const remove = await screen.findByRole("button", { name: "합성 선생님 최근 본 기록 삭제" });
    fireEvent.click(remove);
    fireEvent.click(remove);
    expect(mocks.deleteViews).toHaveBeenCalledTimes(1);
    expect(mocks.deleteViews).toHaveBeenCalledWith({ data: { counselorId } });
    mocks.library.mockResolvedValue(library());
    await act(async () => pending.resolve({ actorId, changed: true }));
    expect(await screen.findByText("아직 최근 본 선생님이 없습니다.")).toBeInTheDocument();
  });
  it("masks already loaded private values immediately on account switch and logout", async () => {
    mocks.library.mockResolvedValueOnce(
      library({
        recentSearches: [{ id: searchId, query: "이전 계정 비공개 검색", createdAt: "now" }],
      }),
    );
    const pending = deferred<Library>();
    mocks.library.mockReturnValueOnce(pending.promise);
    const { rerender } = render(<CounselorLibrary mode="searches" />);
    await screen.findByRole("link", { name: "이전 계정 비공개 검색" });
    mocks.user = { id: otherActor };
    rerender(<CounselorLibrary mode="searches" />);
    expect(screen.queryByText("이전 계정 비공개 검색")).not.toBeInTheDocument();
    await act(async () =>
      pending.resolve(
        library({
          actorId: otherActor,
          recentSearches: [{ id: searchId, query: "새 계정 검색", createdAt: "now" }],
        }),
      ),
    );
    await screen.findByRole("link", { name: "새 계정 검색" });
    mocks.user = null;
    rerender(<CounselorLibrary mode="searches" />);
    expect(screen.queryByText("새 계정 검색")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인하고 보기" })).toBeInTheDocument();
  });
  it("discards a late old-account response and refuses mismatched actor data", async () => {
    const old = deferred<Library>();
    mocks.library.mockReturnValueOnce(old.promise);
    const { rerender } = render(<CounselorLibrary mode="favorites" />);
    await waitFor(() => expect(mocks.library).toHaveBeenCalledTimes(1));
    mocks.user = { id: otherActor };
    mocks.library.mockResolvedValue(library({ favorites: [profile] }));
    rerender(<CounselorLibrary mode="favorites" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("현재 계정");
    await act(async () => old.resolve(library({ favorites: [profile] })));
    expect(screen.queryByText(profile.name)).not.toBeInTheDocument();
  });
});

describe("counselor detail", () => {
  it.each(["hot", "top"])(
    "returns %s home cards and their login to the same ranking origin",
    async (kind) => {
      mocks.user = null;
      mocks.search = { ...normalizeCatalogSearch({}), homeRank: kind };
      const { unmount } = render(<CounselorDetailPage />);
      const expectedReturn = `/#home-ranking-${kind}-${counselorId}`;
      expect(screen.getByRole("link", { name: "인기 목록으로" })).toHaveAttribute(
        "href",
        expectedReturn,
      );
      await screen.findByRole("heading", { name: "합성 선생님 선생님", level: 1 });
      expect(mocks.profile).toHaveBeenCalledWith({ data: { counselorId } });
      const login = new URL(
        screen.getByRole("link", { name: "로그인하고 찜하기" }).getAttribute("href")!,
        "https://local.invalid",
      );
      const returned = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
      expect(returned.pathname).toBe(`/counselors/${counselorId}`);
      expect(returned.searchParams.get("homeRank")).toBe(kind);
      // Remount models a fresh route render from the preserved URL, not actual Auth.
      unmount();
      mocks.user = { id: actorId };
      render(<CounselorDetailPage />);
      expect(screen.getByRole("link", { name: "인기 목록으로" })).toHaveAttribute(
        "href",
        expectedReturn,
      );
    },
  );
  it("rejects invalid home origins and keeps existing unified/discovery returns first", () => {
    mocks.search = { ...normalizeCatalogSearch({}), homeRank: "https://untrusted.invalid" };
    const { rerender } = render(<CounselorDetailPage />);
    expect(screen.queryByRole("link", { name: "인기 목록으로" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "선생님 목록" }).getAttribute("href")).toMatch(
      /^\/counselors\?/,
    );
    mocks.search = {
      ...normalizeCatalogSearch({ query: "합성", page: 2 }),
      searchGroup: "counselors",
      homeRank: "hot",
    };
    rerender(<CounselorDetailPage />);
    expect(screen.getByRole("link", { name: "목록으로" }).getAttribute("href")).toMatch(
      /^\/search\?/,
    );
    expect(screen.queryByRole("link", { name: "인기 목록으로" })).not.toBeInTheDocument();
    mocks.search = {
      ...normalizeCatalogSearch({}),
      discoveryMode: "nearby",
      discoveryArea: "seoul",
      homeRank: "top",
    };
    rerender(<CounselorDetailPage />);
    expect(screen.getByRole("link", { name: "목록으로" }).getAttribute("href")).toContain(
      `#discovery-counselor-${counselorId}`,
    );
    expect(screen.queryByRole("link", { name: "인기 목록으로" })).not.toBeInTheDocument();
  });
  it("returns manual discovery detail and login to the same public filters, page and anchor", async () => {
    mocks.user = null;
    mocks.search = {
      ...normalizeCatalogSearch({ query: "합성", concern: "진로", sort: "reviews", page: 3 }),
      discoveryMode: "nearby",
      discoveryArea: "busan",
      discoveryPage: 2,
      discoveryConcerns: "진로,가족",
    };
    render(<CounselorDetailPage />);
    await screen.findByRole("heading", { name: "합성 선생님 선생님", level: 1 });
    const back = new URL(
      screen.getByRole("link", { name: "목록으로" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(back.pathname).toBe("/counselors");
    expect(back.hash).toBe(`#discovery-counselor-${counselorId}`);
    expect(Object.fromEntries(back.searchParams)).toMatchObject({
      query: "합성",
      concern: "진로",
      sort: "reviews",
      page: "3",
      discoveryMode: "nearby",
      discoveryArea: "busan",
      discoveryPage: "2",
      discoveryConcerns: "진로,가족",
    });
    const login = screen
      .getAllByRole("link")
      .map((link) => new URL(link.getAttribute("href")!, "https://local.invalid"))
      .find((url) => url.pathname === "/login" && url.searchParams.has("redirectTo"))!;
    const returned = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(returned.pathname).toBe(`/counselors/${counselorId}`);
    expect(returned.searchParams.get("discoveryArea")).toBe("busan");
    expect(returned.search).not.toMatch(/latitude|longitude|origin/);
  });
  it("keeps discovery context on upper-filter changes while excluding it from the base catalog RPC", async () => {
    mocks.search = {
      ...normalizeCatalogSearch({ query: "합성", page: 3 }),
      discoveryMode: "nearby",
      discoveryArea: "seoul",
      discoveryPage: 2,
    };
    render(<CounselorsPage />);
    await screen.findByRole("link", { name: "상세 보기" });
    expect(mocks.list).toHaveBeenLastCalledWith({
      data: normalizeCatalogSearch({ query: "합성", page: 3 }),
    });
    fireEvent.change(screen.getByRole("combobox", { name: "정렬" }), {
      target: { value: "price_asc" },
    });
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: {
        ...normalizeCatalogSearch({ query: "합성", sort: "price_asc", page: 1 }),
        discoveryMode: "nearby",
        discoveryArea: "seoul",
        discoveryPage: 1,
        discoveryConcerns: undefined,
      },
    });
  });
  it("shows the public note support label on the profile only while the listing is published", () => {
    const view = render(<CounselorProfileContent profile={{ ...profile, noteSupport: true }} />);
    expect(screen.getByText("상담노트 지원")).toBeVisible();
    view.rerender(<CounselorProfileContent profile={{ ...profile, noteSupport: false }} />);
    expect(screen.queryByText("상담노트 지원")).toBeNull();
    view.rerender(<CounselorProfileContent profile={profile} />);
    expect(screen.queryByText("상담노트 지원")).toBeNull();
  });
  it("renders registered text inertly, rejects unsafe external URLs, and copies only the canonical URL", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const injected = "<img src=x onerror=alert(1)>";
    const { container } = render(
      <CounselorProfileContent
        profile={{
          ...profile,
          introduction: injected,
          cases: [{ title: "진로 사례", body: injected }],
          blogLinks: [
            {
              id: "40000000-0000-4000-8000-000000000001",
              revision: 1,
              label: "공개 블로그",
              url: "https://example.com/profile",
            },
            {
              id: "40000000-0000-4000-8000-000000000002",
              revision: 1,
              label: "위험 링크",
              url: "javascript:alert(1)",
            },
            {
              id: "40000000-0000-4000-8000-000000000003",
              revision: 1,
              label: "인증정보 링크",
              url: "https://user:secret@example.com",
            },
          ],
        }}
      />,
    );
    expect(screen.getAllByText(injected)).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: /위험 링크|인증정보 링크/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "공개 블로그 (새 창)" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
    await screen.findByText("소개 링크를 복사했습니다.");
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/counselors/${counselorId}`);
  });
  it("links to existing booking and customer support, and returns login to this detail", async () => {
    mocks.user = null;
    render(<CounselorDetailPage />);
    expect(await screen.findByRole("link", { name: "예약 시간 보기" })).toHaveAttribute(
      "href",
      `/consult?tarotistId=${counselorId}`,
    );
    expect(screen.getByRole("link", { name: "고객센터" })).toHaveAttribute("href", "/support");
    expect(screen.getByRole("link", { name: "로그인하고 찜하기" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(`/counselors/${counselorId}`)}`,
    );
    expect(screen.getByTestId("public-reviews")).toHaveTextContent(counselorId);
    expect(mocks.view).not.toHaveBeenCalled();
  });
  it("keeps a returning consultation selection and list source in the booking and login links", async () => {
    mocks.user = null;
    mocks.search = {
      partySize: 3,
      date: "2026-11-10",
      time: "14:30",
      query: "공개 고민",
      page: 2,
      sort: "price_asc",
      searchGroup: "counselors",
    };
    render(<CounselorDetailPage />);
    const bookingLink = await screen.findByRole("link", { name: "예약 시간 보기" });
    const booking = new URL(bookingLink.getAttribute("href")!, "https://local.invalid");
    expect(booking.pathname).toBe("/consult");
    expect(Object.fromEntries(booking.searchParams)).toEqual({
      tarotistId: counselorId,
      date: "2026-11-10",
      time: "14:30",
      partySize: "3",
      query: "공개 고민",
      sort: "price_asc",
      page: "2",
      searchGroup: "counselors",
    });
    const login = new URL(
      screen.getByRole("link", { name: "로그인하고 찜하기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    const destination = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(destination.pathname).toBe(`/counselors/${counselorId}`);
    expect(destination.searchParams.get("partySize")).toBe("3");
    expect(destination.searchParams.get("date")).toBe("2026-11-10");
    expect(destination.searchParams.get("page")).toBe("2");
    expect(screen.getByRole("link", { name: "목록으로" }).getAttribute("href")).toContain("page=2");
  });
  it("passes explicit invalid party state through detail instead of silently choosing one", async () => {
    mocks.search = { partySize: "invalid" };
    render(<CounselorDetailPage />);
    const link = await screen.findByRole("link", { name: "예약 시간 보기" });
    expect(link).toHaveAttribute("href", `/consult?tarotistId=${counselorId}&partySize=invalid`);
  });
  it("requeries favorites after save and never displays an unconfirmed optimistic state", async () => {
    const pending = deferred<{ actorId: string; changed: boolean }>();
    mocks.favorite.mockReturnValueOnce(pending.promise);
    render(<CounselorPrivateActions actorId={actorId} counselorId={counselorId} />);
    const toggle = await screen.findByRole("button", { name: "선생님 찜하기" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(mocks.favorite).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    mocks.library.mockResolvedValue(library({ favorites: [profile] }));
    await act(async () => pending.resolve({ actorId, changed: true }));
    expect(await screen.findByRole("button", { name: "찜 해제" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(mocks.view).toHaveBeenCalledWith({ data: { counselorId } });
    mocks.favorite.mockResolvedValue({ actorId: otherActor, changed: true });
    fireEvent.click(screen.getByRole("button", { name: "찜 해제" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("변경하지 못했어요");
    expect(screen.getByRole("button", { name: "찜 해제" })).toBeInTheDocument();
  });
});

describe("public catalog URL and search flows", () => {
  it("keeps a guest comparison across pages, limits the selection to three, and allows removal", async () => {
    mocks.user = null;
    const cards = ["가 상담사", "나 상담사", "다 상담사", "라 상담사"].map((name, index) => ({
      ...profile,
      id: `20000000-0000-4000-8000-00000000000${index + 1}`,
      name,
    }));
    mocks.list.mockImplementation(async ({ data }: { data: CatalogQuery }) => ({
      items: data.page === 2 ? cards.slice(2) : cards.slice(0, 2),
      total: cards.length,
      page: data.page,
      size: 2,
      regions: [],
      concerns: [],
    }));
    const { rerender } = render(<CounselorsPage />);
    const first = await screen.findByRole("button", { name: "가 상담사 비교 선택" });
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "비교하기" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "나 상담사 비교 선택" }));
    fireEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: expect.objectContaining({ page: 2 }),
    });
    mocks.search = normalizeCatalogSearch({ page: 2 });
    rerender(<CounselorsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "다 상담사 비교 선택" }));
    const fourth = screen.getByRole("button", { name: "라 상담사 비교 선택" });
    expect(fourth).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "가 상담사 비교 선택 해제" }));
    expect(fourth).toBeEnabled();
    fireEvent.click(fourth);
    const requests = mocks.list.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "비교하기" }));
    const dialog = within(await screen.findByRole("dialog", { name: "선생님 비교" }));
    expect(dialog.getAllByRole("columnheader").map((heading) => heading.textContent)).toEqual([
      "비교 항목",
      "나 상담사",
      "다 상담사",
      "라 상담사",
    ]);
    expect(mocks.list).toHaveBeenCalledTimes(requests);
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.library).not.toHaveBeenCalled();
  });

  it("compares public fields for a member and restores keyboard focus after closing and clearing", async () => {
    const user = userEvent.setup();
    const other = {
      ...profile,
      id: "20000000-0000-4000-8000-000000000002",
      name: "둘째 상담사",
      region: "",
      methods: [],
      price30min: 0,
      noteSupport: true,
      averageRating: 4.7,
      reviewCount: 17,
    };
    mocks.list.mockResolvedValue({
      items: [profile, other],
      total: 2,
      page: 1,
      size: 12,
      regions: ["서울"],
      concerns: ["진로"],
    });
    render(<CounselorsPage />);
    const first = await screen.findByRole("button", { name: `${profile.name} 비교 선택` });
    first.focus();
    await user.keyboard(" ");
    expect(first).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: `${other.name} 비교 선택` }));
    const compare = screen.getByRole("button", { name: "비교하기" });
    compare.focus();
    await user.keyboard("{Enter}");
    const dialog = within(await screen.findByRole("dialog", { name: "선생님 비교" }));
    expect(dialog.getByRole("heading", { name: "선생님 비교" })).toHaveFocus();
    expect(dialog.getByText("서울")).toBeVisible();
    expect(dialog.getByText("30,000원")).toBeVisible();
    expect(dialog.getByText("공개 가격 정보 없음")).toBeVisible();
    expect(dialog.getByText("4.7 / 5")).toBeVisible();
    expect(dialog.getByText("17개")).toBeVisible();
    expect(dialog.getByText("지원")).toBeVisible();
    expect(dialog.getByText("공개 지원 정보 없음")).toBeVisible();
    expect(dialog.getByRole("link", { name: other.name })).toHaveAttribute(
      "href",
      expect.stringContaining(`/counselors/${other.id}`),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(compare).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "전체 해제" }));
    const selection = within(screen.getByRole("region", { name: "상담사 비교" }));
    expect(selection.getByRole("status")).toHaveFocus();
    expect(selection.queryByRole("button")).not.toBeInTheDocument();
    expect(first).toHaveAttribute("aria-pressed", "false");
  });

  it("returns a unified search detail to its original filters, page and result position", async () => {
    mocks.user = null;
    mocks.search = {
      ...normalizeCatalogSearch({
        query: "합성",
        page: 2,
        region: "서울",
        sort: "reviews",
        coupons: true,
      }),
      searchGroup: "counselors",
    };
    render(<CounselorDetailPage />);
    const back = new URL(
      screen.getByRole("link", { name: "목록으로" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(back.pathname).toBe("/search");
    expect(Object.fromEntries(back.searchParams)).toMatchObject({
      query: "합성",
      group: "counselors",
      page: "2",
      region: "서울",
      sort: "reviews",
      coupons: "true",
    });
    expect(back.hash).toBe(`#search-counselors-${counselorId}`);
    expect(screen.queryByRole("link", { name: "선생님 목록" })).not.toBeInTheDocument();
    await screen.findByText(profile.introduction);
    const login = new URL(
      screen.getByRole("link", { name: "로그인하고 찜하기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    const returnedDetail = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(returnedDetail.pathname).toBe(`/counselors/${counselorId}`);
    expect(Object.fromEntries(returnedDetail.searchParams)).toMatchObject({
      query: "합성",
      searchGroup: "counselors",
      page: "2",
      region: "서울",
      sort: "reviews",
      coupons: "true",
    });
  });
  it("keeps exact concern, query, region, sorting and page on detail and the return card anchor", async () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({
      query: "합성",
      concern: "진로",
      region: "서울",
      sort: "rating",
      page: 2,
    });
    const view = render(<CounselorsPage />);
    const detail = await screen.findByRole("link", { name: "상세 보기" });
    const destination = new URL(detail.getAttribute("href")!, "http://local.invalid");
    expect(destination.pathname).toBe(`/counselors/${counselorId}`);
    expect(Object.fromEntries(destination.searchParams)).toMatchObject({
      query: "합성",
      concern: "진로",
      region: "서울",
      sort: "rating",
      page: "2",
    });
    expect(detail.closest("article")).toHaveAttribute("id", `counselor-${counselorId}`);
    view.unmount();
    render(<CounselorDetailPage />);
    const back = new URL(
      screen.getByRole("link", { name: "선생님 목록" }).getAttribute("href")!,
      "http://local.invalid",
    );
    expect(back.pathname).toBe("/counselors");
    expect(Object.fromEntries(back.searchParams)).toEqual(
      Object.fromEntries(destination.searchParams),
    );
    expect(back.hash).toBe(`#counselor-${counselorId}`);
    await screen.findByText(profile.introduction);
  });
  it("keeps filter combinations, resets page on filter change, and reads back navigation from URL", async () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({
      query: "진로",
      region: "서울",
      field: "tarot",
      method: "booking",
      page: 3,
    });
    const { rerender } = render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    fireEvent.change(screen.getByLabelText("고민 주제"), { target: { value: "연애" } });
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: expect.objectContaining({
        query: "진로",
        region: "서울",
        concern: "연애",
        field: "tarot",
        method: "booking",
        page: 1,
      }),
    });
    mocks.search = normalizeCatalogSearch({ query: "뒤로가기 검색", page: 2 });
    rerender(<CounselorsPage />);
    await waitFor(() =>
      expect(screen.getByLabelText("상담사·지역·고민 검색")).toHaveValue("뒤로가기 검색"),
    );
    expect(mocks.list).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ query: "뒤로가기 검색", page: 2 }),
    });
    fireEvent.click(screen.getByRole("button", { name: "초기화" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: normalizeCatalogSearch({}),
    });
  });
  it("uses total and page size for navigation without inventing a waiting count", async () => {
    mocks.user = null;
    mocks.list.mockResolvedValue({
      items: [profile],
      total: 25,
      page: 1,
      size: 12,
      regions: [],
      concerns: [],
    });
    render(<CounselorsPage />);
    await screen.findByText("선생님 25명");
    expect(screen.getByRole("button", { name: "이전 페이지" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: expect.objectContaining({ page: 2 }),
    });
    expect(screen.queryByText(/대기.*25/)).not.toBeInTheDocument();
  });
  it("searches even if authenticated history save fails, with an explicit partial failure", async () => {
    mocks.recordSearch.mockRejectedValueOnce(new Error("history unavailable"));
    const { rerender } = render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    fireEvent.change(screen.getByLabelText("상담사·지역·고민 검색"), {
      target: { value: "  연애  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(mocks.recordSearch).not.toHaveBeenCalled();
    mocks.search = normalizeCatalogSearch({ query: "연애" });
    rerender(<CounselorsPage />);
    expect(
      await screen.findByText("검색은 진행했지만 최근 검색어를 저장하지 못했어요."),
    ).toBeInTheDocument();
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: expect.objectContaining({ query: "연애", page: 1 }),
    });
    expect(mocks.recordSearch).toHaveBeenCalledWith({ data: { query: "연애" } });
  });

  it("records a home/shared URL search once under StrictMode and only records a changed URL query", async () => {
    mocks.search = normalizeCatalogSearch({ query: "  홈에서 검색  " });
    const { rerender } = render(
      <StrictMode>
        <CounselorsPage />
      </StrictMode>,
    );
    await waitFor(() => expect(mocks.recordSearch).toHaveBeenCalledTimes(1));
    expect(mocks.recordSearch).toHaveBeenLastCalledWith({ data: { query: "홈에서 검색" } });
    mocks.search = normalizeCatalogSearch({ query: "홈에서 검색", region: "서울", page: 2 });
    rerender(
      <StrictMode>
        <CounselorsPage />
      </StrictMode>,
    );
    await screen.findByRole("link", { name: profile.name });
    expect(mocks.recordSearch).toHaveBeenCalledTimes(1);
    mocks.search = normalizeCatalogSearch({ query: "다른 검색" });
    rerender(
      <StrictMode>
        <CounselorsPage />
      </StrictMode>,
    );
    await waitFor(() => expect(mocks.recordSearch).toHaveBeenCalledTimes(2));
    expect(mocks.recordSearch).toHaveBeenLastCalledWith({ data: { query: "다른 검색" } });
  });

  it("ignores late history mutation responses after switching the account", async () => {
    const pending = deferred<{ actorId: string; changed: boolean }>();
    mocks.search = normalizeCatalogSearch({ query: "계정별 검색" });
    mocks.recordSearch.mockReturnValueOnce(pending.promise);
    const { rerender } = render(<CounselorsPage />);
    await waitFor(() => expect(mocks.recordSearch).toHaveBeenCalledTimes(1));
    mocks.user = { id: otherActor };
    mocks.library.mockResolvedValue(library({ actorId: otherActor }));
    mocks.recordSearch.mockResolvedValue({ actorId: otherActor, changed: true });
    rerender(<CounselorsPage />);
    await waitFor(() => expect(mocks.recordSearch).toHaveBeenCalledTimes(2));
    await act(async () => pending.resolve({ actorId: "wrong-old-actor", changed: true }));
    expect(
      screen.queryByText("검색은 진행했지만 최근 검색어를 저장하지 못했어요."),
    ).not.toBeInTheDocument();
    mocks.user = null;
    rerender(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    expect(mocks.recordSearch).toHaveBeenCalledTimes(2);
  });
});

describe("counselor profile management", () => {
  it("retains draft on failed save and sends only metadata with a revision", async () => {
    mocks.save.mockRejectedValueOnce(new Error("revision_conflict"));
    render(<CounselorProfileEditor actorId={actorId} initial={management()} reload={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("상세 소개"), { target: { value: "보존할 수정 내용" } });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("입력 내용은 유지됩니다");
    expect(screen.getByLabelText("상세 소개")).toHaveValue("보존할 수정 내용");
    const submitted = mocks.save.mock.calls[0][0].data;
    expect(submitted).toMatchObject({
      counselorId,
      revision: 1,
      introduction: "보존할 수정 내용",
      fields: ["tarot"],
      methods: ["booking"],
    });
    expect(submitted).not.toHaveProperty("price30min");
    expect(submitted).not.toHaveProperty("name");
  });
  it("saves then requeries authoritative data and uses the new revision for the next save", async () => {
    mocks.save.mockResolvedValue(management({ revision: 2, introduction: "저장 응답" }));
    mocks.management.mockResolvedValue(management({ revision: 2, introduction: "서버 재조회" }));
    render(<CounselorProfileEditor actorId={actorId} initial={management()} reload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await screen.findByText("소개를 저장하고 저장된 내용을 다시 확인했습니다.");
    expect(screen.getByLabelText("상세 소개")).toHaveValue("서버 재조회");
    expect(mocks.management).toHaveBeenLastCalledWith({ data: { counselorId } });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1][0].data.revision).toBe(2);
  });
  it("does not call the server for unsafe link input and confirms draft-discard reload", async () => {
    const reload = vi.fn();
    render(<CounselorProfileEditor actorId={actorId} initial={management()} reload={reload} />);
    fireEvent.click(screen.getByRole("button", { name: "외부 링크 추가" }));
    fireEvent.change(screen.getByLabelText("링크 1 제목"), { target: { value: "블로그" } });
    fireEvent.change(screen.getByLabelText("링크 1 HTTPS 주소"), {
      target: { value: "http://example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("HTTPS");
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 다시 불러오기" }));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "입력 유지" }));
    expect(screen.getByLabelText("링크 1 제목")).toHaveValue("블로그");
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 다시 불러오기" }));
    fireEvent.click(screen.getByRole("button", { name: "입력 버리고 불러오기" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });
  it("keeps save and reread failures separate and preserves the saved revision", async () => {
    mocks.save.mockResolvedValue(management({ revision: 2 }));
    mocks.management.mockRejectedValue(new Error("read unavailable"));
    render(<CounselorProfileEditor actorId={actorId} initial={management()} reload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    expect(
      await screen.findByText(/저장 응답을 받았지만 재조회하지 못했습니다/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1][0].data.revision).toBe(2);
  });
  it("hides editor controls when server denies role access and offers retry", async () => {
    mocks.search = {};
    mocks.management.mockRejectedValue(new Error(catalogManagementNotices.forbidden));
    render(<CounselorProfileManagementPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("관리할 권한이 없습니다.");
    expect(screen.queryByLabelText("상세 소개")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  });
  it("masks the old account editor and ignores a late save when accounts change", async () => {
    mocks.search = {};
    const pending = deferred<CatalogManagement>();
    mocks.save.mockReturnValueOnce(pending.promise);
    const { rerender } = render(<CounselorProfileManagementPage />);
    fireEvent.change(await screen.findByLabelText("상세 소개"), {
      target: { value: "이전 계정 작성중" },
    });
    fireEvent.click(screen.getByRole("button", { name: "소개 저장" }));
    mocks.user = { id: otherActor };
    mocks.management.mockRejectedValue(new Error("denied"));
    rerender(<CounselorProfileManagementPage />);
    expect(screen.queryByDisplayValue("이전 계정 작성중")).not.toBeInTheDocument();
    await screen.findByRole("alert");
    await act(async () =>
      pending.resolve(management({ revision: 2, introduction: "이전 저장 결과" })),
    );
    expect(screen.queryByDisplayValue("이전 저장 결과")).not.toBeInTheDocument();
    expect(
      screen.queryByText("소개를 저장하고 저장된 내용을 다시 확인했습니다."),
    ).not.toBeInTheDocument();
  });
});

describe("personal consulted counselor filter reuses the catalog", () => {
  it("uses only caller data and preserves existing filters while hiding unrelated public discovery", async () => {
    mocks.search = normalizeCatalogSearch({
      consulted: true,
      query: "진로",
      region: "서울",
      sort: "reviews",
      coupons: true,
    });
    render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    expect(screen.getByRole("checkbox", { name: "내가 상담한 선생님" })).toBeChecked();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.discovery).not.toHaveBeenCalled();
    expect(mocks.listConsulted).toHaveBeenLastCalledWith({
      data: normalizeCatalogSearch({
        query: "진로",
        region: "서울",
        sort: "reviews",
        coupons: true,
      }),
    });
    expect(
      mocks.listConsulted.mock.calls.every(
        ([input]) =>
          !Object.hasOwn(input.data, "consulted") && !Object.hasOwn(input.data, "userId"),
      ),
    ).toBe(true);
    const detail = new URL(
      screen.getByRole("link", { name: "상세 보기" }).getAttribute("href")!,
      window.location.origin,
    );
    expect(detail.searchParams.get("consulted")).toBe("true");
    expect(detail.searchParams.get("region")).toBe("서울");
  });
  it("does not fall back to public results for a guest personal URL and retains the requested page after login", () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({
      consulted: true,
      query: "진로",
      region: "부산",
      page: 2,
    });
    render(<CounselorsPage />);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.listConsulted).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "상담사 검색 결과" })).not.toBeInTheDocument();
    const login = new URL(
      screen.getByRole("link", { name: "로그인하고 확인" }).getAttribute("href")!,
      window.location.origin,
    );
    const back = new URL(login.searchParams.get("redirectTo")!, window.location.origin);
    expect(back.pathname).toBe("/counselors");
    expect(Object.fromEntries(back.searchParams)).toMatchObject({
      consulted: "true",
      query: "진로",
      region: "부산",
      page: "2",
    });
  });
  it("opens login when a guest chooses the personal filter without dropping the other conditions", async () => {
    mocks.user = null;
    mocks.search = normalizeCatalogSearch({
      query: "합성",
      region: "서울",
      page: 3,
      coupons: true,
    });
    render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    fireEvent.click(screen.getByRole("checkbox", { name: "내가 상담한 선생님" }));
    const destination = mocks.navigate.mock.calls.at(-1)![0];
    expect(destination.to).toBe("/login");
    expect(
      Object.fromEntries(
        new URL(destination.search.redirectTo, window.location.origin).searchParams,
      ),
    ).toMatchObject({
      consulted: "true",
      query: "합성",
      region: "서울",
      coupons: "true",
      page: "1",
    });
    expect(mocks.listConsulted).not.toHaveBeenCalled();
  });
  it("resets pages on changed conditions and fully clears the personal selection on reset", async () => {
    mocks.search = normalizeCatalogSearch({ consulted: true, region: "서울", page: 2 });
    mocks.listConsulted.mockResolvedValue({
      actorId,
      items: [profile],
      total: 30,
      page: 2,
      size: 12,
      regions: ["서울", "부산"],
      concerns: ["진로"],
    });
    render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    fireEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: expect.objectContaining({ consulted: true, page: 3, region: "서울" }),
    });
    fireEvent.change(screen.getByRole("combobox", { name: "활동 지역" }), {
      target: { value: "부산" },
    });
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: expect.objectContaining({ consulted: true, page: 1, region: "부산" }),
    });
    fireEvent.click(screen.getByRole("button", { name: "초기화" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/counselors",
      search: normalizeCatalogSearch({}),
    });
  });
  it.each([undefined, "counselors" as const])(
    "returns from a counselor detail to the same personal filters and page with marker %s",
    async (searchGroup) => {
      mocks.search = {
        ...normalizeCatalogSearch({
          consulted: true,
          query: "합성",
          page: 2,
          region: "서울",
          coupons: true,
        }),
        homeRank: "reviews",
        searchGroup,
      };
      mocks.user = null;
      render(<CounselorDetailPage />);
      await screen.findByText(profile.introduction);
      const back = new URL(
        screen
          .getByRole("link", { name: searchGroup ? "목록으로" : "선생님 목록" })
          .getAttribute("href")!,
        window.location.origin,
      );
      expect(back.pathname).toBe(searchGroup ? "/search" : "/counselors");
      expect(Object.fromEntries(back.searchParams)).toMatchObject({
        consulted: "true",
        query: "합성",
        page: "2",
        region: "서울",
      });
      const login = new URL(
        screen.getByRole("link", { name: "로그인하고 찜하기" }).getAttribute("href")!,
        window.location.origin,
      );
      expect(
        new URL(login.searchParams.get("redirectTo")!, window.location.origin).searchParams.get(
          "consulted",
        ),
      ).toBe("true");
      expect(screen.queryByRole("link", { name: "인기 목록으로" })).not.toBeInTheDocument();
    },
  );
  it("masks a personal result while rechecking the same account and waits for the new read", async () => {
    mocks.search = normalizeCatalogSearch({ consulted: true });
    const { rerender } = render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    mocks.authLoading = true;
    rerender(<CounselorsPage />);
    expect(screen.queryByRole("link", { name: profile.name })).not.toBeInTheDocument();
    const pending = deferred<{
      actorId: string;
      items: CounselorProfile[];
      total: number;
      page: number;
      size: number;
      regions: string[];
      concerns: string[];
    }>();
    mocks.listConsulted.mockReturnValueOnce(pending.promise);
    mocks.authLoading = false;
    rerender(<CounselorsPage />);
    expect(screen.queryByRole("link", { name: profile.name })).not.toBeInTheDocument();
    await act(async () =>
      pending.resolve({
        actorId,
        items: [profile],
        total: 1,
        page: 1,
        size: 12,
        regions: [],
        concerns: [],
      }),
    );
    await screen.findByRole("link", { name: profile.name });
  });
  it("does not restore A's late personal response after switching to B", async () => {
    mocks.search = normalizeCatalogSearch({ consulted: true });
    const pending = deferred<{
      actorId: string;
      items: CounselorProfile[];
      total: number;
      page: number;
      size: number;
      regions: string[];
      concerns: string[];
    }>();
    mocks.listConsulted.mockReturnValueOnce(pending.promise);
    const { rerender } = render(<CounselorsPage />);
    await waitFor(() => expect(mocks.listConsulted).toHaveBeenCalledTimes(1));
    mocks.user = { id: otherActor };
    mocks.listConsulted.mockResolvedValue({
      actorId: otherActor,
      items: [],
      total: 0,
      page: 1,
      size: 12,
      regions: [],
      concerns: [],
    });
    rerender(<CounselorsPage />);
    await screen.findByText("조건에 맞는 선생님이 없습니다.");
    await act(async () =>
      pending.resolve({
        actorId,
        items: [profile],
        total: 1,
        page: 1,
        size: 12,
        regions: [],
        concerns: [],
      }),
    );
    expect(screen.queryByRole("link", { name: profile.name })).not.toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("rejects a different caller result and does not show public substitutes on read failure", async () => {
    mocks.search = normalizeCatalogSearch({ consulted: true, page: 2 });
    mocks.listConsulted.mockResolvedValue({
      actorId: otherActor,
      items: [profile],
      total: 1,
      page: 2,
      size: 12,
      regions: [],
      concerns: [],
    });
    render(<CounselorsPage />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("link", { name: profile.name })).not.toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
    const link = new URL(
      screen.getByRole("link", { name: "로그인하고 확인" }).getAttribute("href")!,
      window.location.origin,
    );
    expect(
      new URL(link.searchParams.get("redirectTo")!, window.location.origin).searchParams.get(
        "page",
      ),
    ).toBe("2");
  });
  it("keeps public discovery and the existing public endpoint unchanged when the filter is off", async () => {
    render(<CounselorsPage />);
    await screen.findByRole("link", { name: profile.name });
    expect(mocks.listConsulted).not.toHaveBeenCalled();
    expect(mocks.discovery).toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: "내가 상담한 선생님" })).not.toBeChecked();
  });
});
