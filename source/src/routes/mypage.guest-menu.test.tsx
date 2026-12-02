import type { ComponentType, ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  installRouteHarness,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

const navigation = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/avatar.functions", () => ({
  avatarUploadStatusFn: vi.fn(async () => ({ available: false })),
  uploadAvatarFn: vi.fn(),
}));
vi.mock("@/lib/profile.functions", () => ({ saveDisplayNameFn: vi.fn() }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/development-diagnostics", () => ({ DevelopmentDiagnostics: () => null }));
vi.mock("@/components/counselor-workspace-links", () => ({ CounselorWorkspaceLinks: () => null }));
vi.mock("@/components/operations-workspace-links", () => ({
  OperationsWorkspaceLinks: () => null,
}));
vi.mock("@/components/counselor-library", () => ({
  CounselorLibrary: ({ mode, title }: { mode: string; title: string }) => (
    <section aria-label={title} data-library={mode} />
  ),
}));
vi.mock("@/components/member-settings", () => ({ AccountPreferencesPanel: () => null }));
vi.mock("@/components/tarot-history", () => ({ TarotHistory: () => null }));
vi.mock("@/components/tarotist-reviews", () => ({ BookingReviewEntry: () => null }));
vi.mock("@/components/export-history-list", () => ({ ExportHistoryList: () => null }));

async function setup(
  auth: HarnessAuth = { user: null },
  searchState: Record<string, unknown> = {},
) {
  const base = makeSupabaseClient({
    profiles: { single: { display_name: "합성 회원 전용", avatar_url: null } },
    bookings: { list: [] },
  });
  const client = { ...base, from: vi.fn(base.from), rpc: vi.fn(base.rpc), removeChannel: vi.fn() };
  installRouteHarness({ reset: true, auth, supabase: client });
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule(searchState)),
    useNavigate: () => navigation,
    Link: ({
      to,
      search,
      children,
      ...props
    }: {
      to: string;
      search?: Record<string, string | number>;
      children: ReactNode;
    }) => (
      <a
        {...props}
        href={
          to +
          (search
            ? "?" +
              new URLSearchParams(
                Object.entries(search).map(([key, value]) => [key, String(value)]),
              ).toString()
            : "")
        }
      >
        {children}
      </a>
    ),
  }));
  const { Route } = await import("./mypage");
  const Page = Route.options.component as ComponentType;
  const view = render(<Page />);
  return { auth, client, Page, view };
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.resetModules();
});

it("opens real service links to guests without fetching private records or forcing login", async () => {
  const { client } = await setup();
  expect(screen.getByRole("heading", { name: "마이페이지" })).toBeVisible();
  const menu = within(screen.getByRole("navigation", { name: "서비스 메뉴" }));
  expect(menu.getByRole("link", { name: "포인트 내역" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fbenefits%3Fview%3Dpoints",
  );
  expect(menu.getByRole("link", { name: "찜목록" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fmypage%3Fview%3Dfavorites",
  );
  expect(menu.getByRole("link", { name: "쿠폰함" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fbenefits%3Fview%3Dcoupons",
  );
  expect(menu.getByRole("link", { name: "결제내역" })).toHaveAttribute("href", "/payments/history");
  expect(menu.getByRole("link", { name: "음성 노트" })).toHaveAttribute("href", "/audio-notes");
  expect(menu.getByRole("link", { name: "영상 목록" })).toHaveAttribute("href", "/videos");
  expect(menu.getByRole("link", { name: "시청 기록" })).toHaveAttribute("href", "/videos/history");
  expect(menu.getByRole("link", { name: "자주 묻는 질문" })).toHaveAttribute("href", "/help");
  expect(menu.getByRole("link", { name: "상담사 입점" })).toHaveAttribute(
    "href",
    "/counselor-apply",
  );
  expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fmypage",
  );
  expect(screen.queryByRole("button", { name: "프로필 편집" })).not.toBeInTheDocument();
  expect(screen.queryByText(/합성 회원 전용|000|잔액/)).not.toBeInTheDocument();
  expect(client.from).not.toHaveBeenCalled();
  expect(client.rpc).not.toHaveBeenCalled();
  expect(navigation).not.toHaveBeenCalled();
});

it("preserves the existing menu destinations and search values in the shared menu", async () => {
  await setup();
  const menu = within(screen.getByRole("navigation", { name: "서비스 메뉴" }));
  expect(menu.getByRole("link", { name: "내 글" })).toHaveAttribute(
    "href",
    "/community?scope=mine",
  );
  expect(menu.getByRole("link", { name: "내 질문" })).toHaveAttribute(
    "href",
    "/questions?scope=mine",
  );
  expect(menu.getByRole("link", { name: "시험 특가" })).toHaveAttribute(
    "href",
    "/trial-deals?page=1",
  );
  expect(menu.getByRole("link", { name: "내 시험 신청" })).toHaveAttribute(
    "href",
    "/trial-deals/mine?page=1",
  );
  expect(menu.getByRole("link", { name: "출석·혜택" })).toHaveAttribute("href", "/benefits");
  expect(menu.getByRole("link", { name: "내 후기" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fmy-reviews",
  );
  expect(menu.getByRole("link", { name: "선물함" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fgifts",
  );
  expect(
    menu.getAllByRole("link").every((link) => link.getAttribute("href")?.startsWith("/")),
  ).toBe(true);
});

it("waits for Auth initialization before mounting either guest or private account content", async () => {
  const { auth, client, Page, view } = await setup({ user: null, loading: true });
  expect(screen.getByRole("status", { name: "계정 확인 중" })).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "서비스 메뉴" })).not.toBeInTheDocument();
  expect(client.from).not.toHaveBeenCalled();
  auth.loading = false;
  view.rerender(<Page />);
  expect(screen.getByRole("link", { name: "음성 노트" })).toBeVisible();
  expect(navigation).not.toHaveBeenCalled();
});

it("keeps the authenticated workspace and removes it immediately on logout", async () => {
  const { auth, client, Page, view } = await setup();
  auth.user = { id: "10000000-0000-4000-8000-000000000001", email: "owned@example.invalid" };
  view.rerender(<Page />);
  await screen.findByText("합성 회원 전용 님");
  expect(screen.getByRole("button", { name: "프로필 편집" })).toBeVisible();
  const menu = within(screen.getByRole("region", { name: "내 서비스 바로가기" }));
  expect(menu.getByRole("link", { name: "영상 목록" })).toHaveAttribute("href", "/videos");
  expect(menu.getByRole("link", { name: "시청 기록" })).toHaveAttribute("href", "/videos/history");
  expect(screen.getByRole("link", { name: "상담사 입점" })).toHaveAttribute(
    "href",
    "/counselor-apply",
  );
  expect(screen.getByRole("link", { name: "찜목록" })).toHaveAttribute(
    "href",
    "/mypage?view=favorites",
  );
  expect(screen.getByRole("link", { name: "쿠폰함" })).toHaveAttribute(
    "href",
    "/benefits?view=coupons",
  );
  expect(screen.getByRole("link", { name: "음성 노트" })).toHaveAttribute("href", "/audio-notes");
  expect(screen.getByRole("link", { name: "포인트 내역" })).toHaveAttribute(
    "href",
    "/benefits?view=points",
  );
  expect(screen.queryByRole("navigation", { name: "서비스 메뉴" })).not.toBeInTheDocument();
  expect(client.from).toHaveBeenCalledWith("bookings");
  client.from.mockClear();
  auth.user = null;
  view.rerender(<Page />);
  expect(screen.queryByText("합성 회원 전용 님")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "프로필 편집" })).not.toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "서비스 메뉴" })).toBeVisible();
  await waitFor(() => expect(client.removeChannel).toHaveBeenCalled());
  expect(client.from).not.toHaveBeenCalled();
  expect(navigation).not.toHaveBeenCalled();
});

it("opens the saved favorites destination after login and hides the library on logout", async () => {
  const { auth, Page, view, client } = await setup({ user: null }, { view: "favorites" });
  expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
    "href",
    "/login?redirectTo=%2Fmypage%3Fview%3Dfavorites",
  );
  expect(screen.queryByRole("region", { name: "찜목록" })).not.toBeInTheDocument();
  auth.user = { id: "10000000-0000-4000-8000-000000000001", email: "owned@example.invalid" };
  view.rerender(<Page />);
  expect(screen.getByRole("region", { name: "찜목록" })).toHaveAttribute(
    "data-library",
    "favorites",
  );
  expect(screen.queryByRole("button", { name: "프로필 편집" })).not.toBeInTheDocument();
  expect(client.from).not.toHaveBeenCalledWith("bookings");
  auth.user = null;
  view.rerender(<Page />);
  expect(screen.queryByRole("region", { name: "찜목록" })).not.toBeInTheDocument();
});
