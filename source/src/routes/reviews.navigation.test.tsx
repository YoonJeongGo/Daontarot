import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRootRoute,
  createMemoryHistory,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { parseBookingSearch } from "@/lib/booking-search-parser";
import { questionReviewsHref } from "@/lib/question-review-navigation";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  ownRead: vi.fn(),
  user: null as { id: string } | null,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/review-library.functions", () => ({
  getReviewLibraryFn: mocks.read,
  getMyReviewLibraryFn: mocks.ownRead,
  getReviewHighlightsFn: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/tarotist-reviews", () => ({ BookingReviewEntry: () => null }));
vi.mock("@/components/review-extension-panels", () => ({
  ReviewExtensionText: () => null,
  ReviewExtensionForm: () => null,
}));
vi.mock("@/lib/community.functions", () => ({ deleteBookingReviewFn: vi.fn() }));
import { Route } from "./reviews";
import { Route as OwnRoute } from "./my-reviews";

const tarotistId = "11111111-1111-4111-8111-111111111111";
const returnTo = "/question-requests?scope=all&kind=choice&page=2&position=500";

async function open(initialEntry: string) {
  const root = createRootRoute({ component: Outlet });
  const own = initialEntry.startsWith("/my-reviews");
  const route = own
    ? OwnRoute.update({ getParentRoute: () => root, path: "/my-reviews" } as never)
    : Route.update({ getParentRoute: () => root, path: "/reviews" } as never);
  const history = createMemoryHistory({ initialEntries: [initialEntry] });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history,
    parseSearch: parseBookingSearch,
    defaultPendingMinMs: 0,
  });
  await act(async () => {
    await router.load();
  });
  const view = render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: own ? "내 후기" : "후기 모음" });
  return { router, history, view };
}

beforeEach(() => {
  mocks.user = null;
  mocks.ownRead.mockReset();
  mocks.ownRead.mockImplementation(async ({ data }) => ({
    actorId: data.expectedActorId,
    page: data.page,
    size: 10,
    items: [],
    total: 25,
  }));
  mocks.read.mockReset();
  mocks.read.mockImplementation(async ({ data }) => ({
    items: [],
    total: 21,
    page: data.page,
    size: 10,
  }));
});

describe("actual private review route and memory history with a mocked caller", () => {
  it.each([
    ["?filter=hidden&filter=followup&page=2&bookingId=private", "?page=2", "all", 2],
    ["?filter=hidden&page=2&page=2&redirectTo=/mypage", "?filter=hidden", "hidden", 1],
    ["?page=10001&filter=followup&email=private", "?filter=followup", "followup", 1],
    ["?filter=%5B%22hidden%22%5D&page=10000", "?page=10000", "all", 10000],
  ])(
    "normalizes a direct address and its guest return per field: %s",
    async (input, canonical, filter, page) => {
      const run = await open("/my-reviews" + input);
      const href = screen.getByRole("link", { name: "로그인" }).getAttribute("href")!;
      expect(new URL(href, "https://local.invalid").searchParams.get("redirectTo")).toBe(
        "/my-reviews" + canonical,
      );
      expect(run.history.location.href).toBe("/my-reviews" + canonical);
      expect(mocks.ownRead).not.toHaveBeenCalled();
      run.view.unmount();
      mocks.user = { id: "synthetic-owner" };
      const loggedIn = await open("/my-reviews" + canonical);
      await waitFor(() =>
        expect(mocks.ownRead).toHaveBeenCalledWith({
          data: { expectedActorId: mocks.user!.id, filter, page },
        }),
      );
      expect(screen.getByRole("combobox", { name: "후기 보기" })).toHaveValue(filter);
      loggedIn.view.unmount();
    },
  );
  it("keeps selection, request and address in sync on filter, page, back, forward and reload", async () => {
    mocks.user = { id: "synthetic-owner" };
    const run = await open("/my-reviews?filter=hidden&page=2");
    const assertAt = async (filter: string, page: number, href: string) => {
      await waitFor(() =>
        expect(mocks.ownRead).toHaveBeenLastCalledWith({
          data: { expectedActorId: "synthetic-owner", filter, page },
        }),
      );
      expect(screen.getByRole("combobox", { name: "후기 보기" })).toHaveValue(filter);
      expect(run.history.location.href).toBe(href);
    };
    await assertAt("hidden", 2, "/my-reviews?filter=hidden&page=2");
    fireEvent.change(screen.getByRole("combobox", { name: "후기 보기" }), {
      target: { value: "followup" },
    });
    await assertAt("followup", 1, "/my-reviews?filter=followup");
    fireEvent.click(await screen.findByRole("button", { name: "다음" }));
    await assertAt("followup", 2, "/my-reviews?filter=followup&page=2");
    await act(async () => run.history.back());
    await assertAt("followup", 1, "/my-reviews?filter=followup");
    await act(async () => run.history.forward());
    await assertAt("followup", 2, "/my-reviews?filter=followup&page=2");
    const href = run.history.location.href;
    run.view.unmount();
    const restored = await open(href);
    await screen.findByText("내 후기 25개");
    expect(restored.history.location.href).toBe(href);
  });
  it("replaces an out-of-range page only after the user selects a confirmed recovery action", async () => {
    mocks.user = { id: "synthetic-owner" };
    mocks.ownRead.mockImplementation(async ({ data }) => ({
      actorId: data.expectedActorId,
      page: data.page,
      size: 10,
      items: [],
      total: 10,
    }));
    const run = await open("/my-reviews?filter=hidden&page=2");
    expect(await screen.findByText("이 페이지에 후기가 없어요.")).toBeVisible();
    expect(mocks.ownRead).toHaveBeenCalledTimes(1);
    const entries = run.history.length;
    fireEvent.click(screen.getByRole("button", { name: "첫 페이지로" }));
    await waitFor(() => expect(run.history.location.href).toBe("/my-reviews?filter=hidden"));
    expect(run.history.length).toBe(entries);
    await waitFor(() => expect(mocks.ownRead).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "첫 페이지로" })).not.toBeInTheDocument();
  });
});

describe("actual review route and installed memory router with a mocked read API", () => {
  it("keeps a matching counselor return through paging and reload without sending it to the API", async () => {
    const back = `/counselors/${tarotistId}?query=family&page=2&sort=rating`;
    const args = new URLSearchParams({ tarotistId, style: "차분한", profileReturn: back });
    const run = await open("/reviews?" + args);
    expect(screen.getByRole("link", { name: "선생님 소개로 돌아가기" })).toHaveAttribute(
      "href",
      back,
    );
    expect(mocks.read).toHaveBeenLastCalledWith({
      data: { tarotistId, mode: "all", concern: "", style: "차분한", page: 1 },
    });
    fireEvent.click(await screen.findByRole("button", { name: "다음" }));
    await waitFor(() => expect(mocks.read.mock.lastCall?.[0].data.page).toBe(2));
    const location = run.history.location.href;
    run.view.unmount();
    const restored = await open(location);
    expect(screen.getByRole("link", { name: "선생님 소개로 돌아가기" })).toHaveAttribute(
      "href",
      back,
    );
    fireEvent.click(screen.getByRole("button", { name: "모든 선생님 후기" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "선생님 소개로 돌아가기" }),
      ).not.toBeInTheDocument(),
    );
    restored.view.unmount();
  });
  it.each([
    "https://elsewhere.invalid",
    "//elsewhere.invalid",
    "/mypage",
    "/counselors/22222222-2222-4222-8222-222222222222",
  ])("rejects unrelated counselor return %s", async (profileReturn) => {
    const run = await open("/reviews?" + new URLSearchParams({ tarotistId, profileReturn }));
    expect(screen.queryByRole("link", { name: "선생님 소개로 돌아가기" })).not.toBeInTheDocument();
    run.view.unmount();
  });
  it("keeps filters and the safe question return through a style change, history back and reconstruction", async () => {
    const initial =
      questionReviewsHref(tarotistId, "followup", returnTo) + "&concern=연애&style=차분한";
    // Keep exactly one page field, as the existing question link starts on page one.
    const url = new URL(initial, "https://local.invalid");
    url.searchParams.set("page", "2");
    const run = await open(url.pathname + url.search);
    await waitFor(() =>
      expect(mocks.read).toHaveBeenLastCalledWith({
        data: { tarotistId, mode: "followup", concern: "연애", style: "차분한", page: 2 },
      }),
    );
    expect(screen.getByRole("link", { name: "질문으로 돌아가기" })).toHaveAttribute(
      "href",
      returnTo,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "상담 스타일" }), {
      target: { value: "구체적인" },
    });
    await waitFor(() =>
      expect(mocks.read).toHaveBeenLastCalledWith({
        data: { tarotistId, mode: "followup", concern: "연애", style: "구체적인", page: 1 },
      }),
    );
    const selectedUrl = run.history.location.href;
    expect(parseBookingSearch(run.history.location.search)).toMatchObject({
      tarotistId,
      mode: "followup",
      concern: "연애",
      style: "구체적인",
      page: 1,
      questionReturn: returnTo,
    });
    await act(async () => {
      run.history.back();
    });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "상담 스타일" })).toHaveValue("차분한"),
    );
    await waitFor(() =>
      expect(mocks.read).toHaveBeenLastCalledWith({
        data: { tarotistId, mode: "followup", concern: "연애", style: "차분한", page: 2 },
      }),
    );
    run.view.unmount();
    const restored = await open(selectedUrl);
    await waitFor(() =>
      expect(mocks.read).toHaveBeenLastCalledWith({
        data: { tarotistId, mode: "followup", concern: "연애", style: "구체적인", page: 1 },
      }),
    );
    expect(screen.getByRole("link", { name: "질문으로 돌아가기" })).toHaveAttribute(
      "href",
      returnTo,
    );
    restored.view.unmount();
  });
  it("removes duplicated style without wiping the valid page/mode/counselor and rejects external return", async () => {
    const run = await open(
      `/reviews?tarotistId=${tarotistId}&mode=helpful&concern=직장&page=3&style=차분한&style=직설적인&questionReturn=https://evil.invalid`,
    );
    await waitFor(() =>
      expect(mocks.read).toHaveBeenLastCalledWith({
        data: { tarotistId, mode: "helpful", concern: "직장", style: "", page: 3 },
      }),
    );
    expect(screen.getByRole("combobox", { name: "상담 스타일" })).toHaveValue("");
    expect(screen.queryByRole("link", { name: "질문으로 돌아가기" })).not.toBeInTheDocument();
    run.view.unmount();
  });
});
