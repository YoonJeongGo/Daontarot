import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
} from "@tanstack/react-router";
import { parseReviewLibrarySearch } from "@/lib/review-library.types";
import { forumSearch } from "@/lib/forum";
const mock = vi.hoisted(() => ({
  user: null as { id: string } | null,
  loading: false,
  error: null as string | null,
  navigate: vi.fn(),
  signIn: vi.fn(),
  component: null as unknown,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    createFileRoute: () => (options: { component: unknown }) => {
      mock.component = options.component;
      return options;
    },
    useNavigate: () => mock.navigate,
    useRouter: () => ({ options: { parseSearch: actual.defaultParseSearch } }),
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  };
});
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.error,
    signIn: mock.signIn,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/public-links", () => ({ getPublicLinks: () => ({}) }));
import "./login";
const Page = () => {
  const Component = mock.component as () => ReactNode;
  return <Component />;
};
beforeEach(() => {
  vi.clearAllMocks();
  mock.user = null;
  mock.loading = false;
  mock.error = null;
  window.history.replaceState(
    {},
    "",
    "/login?redirectTo=" +
      encodeURIComponent("/audio-notes?bookingId=11111111-1111-4111-8111-111111111111"),
  );
});
describe("login destination and history", () => {
  it("distinguishes automatic signup rewards from published event offers without starting authentication", () => {
    window.history.replaceState({}, "", "/login?redirectTo=%2Fgifts");
    render(<Page />);
    expect(screen.getByText("현재 회원가입만으로 지급되는 포인트나 쿠폰은 없어요.")).toBeVisible();
    expect(screen.getByRole("link", { name: "공개 이벤트 보기" })).toHaveAttribute(
      "href",
      "/events",
    );
    expect(mock.signIn).not.toHaveBeenCalled();
    expect(mock.navigate).not.toHaveBeenCalled();
  });
  function openExpiredReturn() {
    window.history.replaceState(
      {},
      "",
      "/login?reauth=1&redirectTo=" +
        encodeURIComponent("/my-reviews?filter=followup&page=2&bookingId=private"),
    );
    mock.user = { id: "A" };
    return render(<Page />);
  }
  function startEmail() {
    fireEvent.click(screen.getByRole("button", { name: "이메일로 로그인" }));
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "a@example.invalid" } });
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "synthetic-only" } });
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
  }
  it("requires fresh successful credentials for the current actor even if another stored account appears", async () => {
    const view = openExpiredReturn();
    expect(mock.navigate).not.toHaveBeenCalled();
    mock.user = { id: "B" };
    view.rerender(<Page />);
    expect(mock.navigate).not.toHaveBeenCalled();
    mock.signIn.mockResolvedValueOnce({ error: "invalid" });
    startEmail();
    await screen.findByText("로그인하지 못했어요. 이메일과 비밀번호를 확인해 주세요.");
    expect(mock.navigate).not.toHaveBeenCalled();
    mock.signIn.mockResolvedValueOnce({ error: null, userId: "B" });
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "synthetic-retry" } });
    fireEvent.submit(screen.getByRole("form", { name: "이메일 로그인" }));
    await waitFor(() =>
      expect(mock.navigate).toHaveBeenCalledExactlyOnceWith({
        to: "/my-reviews",
        search: { filter: "followup", page: 2 },
        hash: "",
        replace: true,
      }),
    );
  });
  it("waits for the confirmed actor and ignores a late reply after explicit cancellation", async () => {
    let finish!: (value: { error: null; userId: string }) => void;
    mock.signIn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = openExpiredReturn();
    startEmail();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    await act(async () => finish({ error: null, userId: "A" }));
    expect(mock.navigate).not.toHaveBeenCalled();
    mock.signIn.mockResolvedValueOnce({ error: null, userId: "B" });
    startEmail();
    await waitFor(() =>
      expect(screen.getByRole("form", { name: "이메일 로그인" })).toHaveAttribute(
        "aria-busy",
        "false",
      ),
    );
    expect(mock.navigate).not.toHaveBeenCalled();
    mock.user = { id: "B" };
    view.rerender(<Page />);
    await waitFor(() => expect(mock.navigate).toHaveBeenCalledTimes(1));
  });
  it("preserves numeric pages, review mode and text query through the installed router's validation", () => {
    const root = createRootRoute();
    const reviews = createRoute({
      getParentRoute: () => root,
      path: "/reviews",
      validateSearch: parseReviewLibrarySearch,
    });
    const community = createRoute({
      getParentRoute: () => root,
      path: "/community",
      validateSearch: forumSearch,
    });
    const router = createRouter({
      routeTree: root.addChildren([reviews, community]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const cases = [
      {
        destination:
          "/reviews?tarotistId=11111111-1111-4111-8111-111111111111&mode=followup&page=2&concern=" +
          encodeURIComponent("연애"),
        expected: {
          tarotistId: "11111111-1111-4111-8111-111111111111",
          mode: "followup",
          page: 2,
          concern: "연애",
        },
      },
      {
        destination: "/community?query=" + encodeURIComponent("관계 고민") + "&page=3&sort=week",
        expected: { query: "관계 고민", page: 3, sort: "week" },
      },
    ];
    for (const { destination, expected } of cases) {
      mock.navigate.mockClear();
      window.history.replaceState({}, "", "/login?redirectTo=" + encodeURIComponent(destination));
      mock.user = { id: "synthetic" };
      const view = render(<Page />);
      const navigation = mock.navigate.mock.calls[0][0];
      expect(navigation.search).toMatchObject(expected);
      const built = router.buildLocation({ ...navigation, _includeValidateSearch: true });
      expect(built.search).toMatchObject(expected);
      expect(router.options.parseSearch(built.searchStr)).toMatchObject(expected);
      expect(navigation.replace).toBe(true);
      view.unmount();
    }
    const wrong = router.buildLocation({
      to: "/reviews",
      search: { tarotistId: null, mode: "followup", concern: "", page: "2" } as never,
      _includeValidateSearch: true,
    });
    expect(wrong.search).toMatchObject({ page: 1, mode: "followup", style: "" });
  });
  it("waits for initialization and replaces login after a restored valid session", () => {
    mock.loading = true;
    mock.user = { id: "synthetic" };
    const view = render(<Page />);
    expect(mock.navigate).not.toHaveBeenCalled();
    mock.loading = false;
    view.rerender(<Page />);
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/audio-notes",
      search: { bookingId: "11111111-1111-4111-8111-111111111111" },
      hash: "",
      replace: true,
    });
  });
  it.each([
    "https://untrusted.invalid",
    "/login?redirectTo=/audio-notes",
    "/api/public/auth/kakao/start",
    "/%2f%2funtrusted.invalid",
  ])("uses the safe default for invalid destination %s", (destination) => {
    window.history.replaceState({}, "", "/login?redirectTo=" + encodeURIComponent(destination));
    mock.user = { id: "synthetic" };
    render(<Page />);
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/mypage",
      search: {},
      hash: "",
      replace: true,
    });
  });
  it("keeps cancellation visible without starting another login or exposing private data", () => {
    const destination = "/audio-notes?bookingId=11111111-1111-4111-8111-111111111111";
    window.history.replaceState(
      {},
      "",
      "/login?kakao_error=missing_code&redirectTo=" + encodeURIComponent(destination),
    );
    render(<Page />);
    expect(screen.getByRole("alert")).toHaveTextContent("카카오 인증이 취소되었습니다.");
    expect(mock.navigate).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get("redirectTo")).toBe(destination);
  });
  it("keeps authentication connection failure separate from a valid session", () => {
    mock.user = { id: "synthetic" };
    mock.error = "로그인에 연결하지 못했어요.";
    render(<Page />);
    expect(mock.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "카카오로 시작하기" })).toBeDisabled();
  });
});
