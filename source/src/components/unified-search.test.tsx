import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchFilters, SearchResult } from "@/lib/unified-search";
import { publicServerFnFetch } from "@/integrations/supabase/public-server-fn-fetch";
import type { ReactNode } from "react";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  pub: vi.fn(),
  signed: vi.fn(),
  catalog: vi.fn(),
  popular: vi.fn(),
  authLoading: false,
  authError: null as string | null,
  retry: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    hash,
    children,
    ...props
  }: {
    to: string;
    search?: Record<string, unknown>;
    hash?: string;
    children?: ReactNode;
  }) => (
    <a
      {...props}
      href={
        to +
        (search
          ? "?" + new URLSearchParams(Object.entries(search).map(([k, v]) => [k, String(v)]))
          : "") +
        (hash ? "#" + hash : "")
      }
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.user,
    loading: mocks.authLoading,
    error: mocks.authError,
    retryConnection: mocks.retry,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/unified-search.functions", () => ({
  searchPublicFn: mocks.pub,
  searchSignedFn: mocks.signed,
}));
vi.mock("@/lib/catalog.functions", () => ({ listCounselorsFn: mocks.catalog }));
vi.mock("@/lib/catalog-discovery.functions", () => ({ getPopularCatalogTopicsFn: mocks.popular }));
import { UnifiedSearchPage } from "./unified-search";
const filters: SearchFilters = { query: "고민", group: "all", page: 1 };
const id = "12345678-1234-4000-8000-123456789abc";
const result: SearchResult = {
  query: "고민",
  group: "all",
  groups: [
    {
      kind: "questions",
      page: 1,
      size: 10,
      total: 15,
      items: [
        {
          id,
          title: "나의 비공개 질문",
          summary: "비공개 요약",
          private: true,
          href: `/questions/${id}`,
        },
      ],
    },
  ],
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user = { id: "owner-a" };
  mocks.authLoading = false;
  mocks.authError = null;
  mocks.popular.mockResolvedValue({ days: 7, minimumMembers: 5, items: [] });
  mocks.catalog.mockResolvedValue({
    items: [],
    concerns: ["진로", "연애"],
    regions: ["서울"],
    total: 0,
    size: 1,
    page: 1,
  });
  mocks.signed.mockResolvedValue(result);
  mocks.pub.mockResolvedValue({
    ...result,
    groups: [{ ...result.groups[0], total: 0, items: [] }],
  });
});
describe("unified search user flow", () => {
  it("searches publicly while checking the account and preserves the input and focus on sign-in", async () => {
    mocks.authLoading = true;
    const onFilter = vi.fn();
    const view = render(<UnifiedSearchPage filters={filters} onFilter={onFilter} />);
    const input = screen.getByRole("searchbox", { name: "통합 검색어" });
    input.focus();
    fireEvent.change(input, { target: { value: "입력 중 검색어" } });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(onFilter).toHaveBeenCalledWith({ ...filters, query: "입력 중 검색어" });
    expect(screen.getByRole("link", { name: "인기 선생님 순위 보기" })).toBeVisible();
    expect(screen.queryByText("내가 상담한 선생님")).not.toBeInTheDocument();
    await screen.findByText("검색 결과가 없어요.");
    expect(mocks.pub).toHaveBeenCalledWith({ data: filters, fetch: publicServerFnFetch });
    expect(mocks.catalog).toHaveBeenCalledWith({ data: { size: 1 }, fetch: publicServerFnFetch });
    expect(mocks.signed).not.toHaveBeenCalled();

    mocks.authLoading = false;
    view.rerender(<UnifiedSearchPage filters={filters} onFilter={onFilter} />);
    expect(screen.getByRole("searchbox")).toBe(input);
    expect(input).toHaveValue("입력 중 검색어");
    expect(input).toHaveFocus();
    expect(screen.getByRole("checkbox", { name: "내가 상담한 선생님" })).toBeEnabled();
    await screen.findByRole("link", { name: "나의 비공개 질문" });
    expect(mocks.signed).toHaveBeenCalledWith({ data: filters });
  });
  it("waits for a verified account before loading a personal-filter link", async () => {
    mocks.authLoading = true;
    const personal = { ...filters, consulted: true as const };
    const onFilter = vi.fn();
    const view = render(<UnifiedSearchPage filters={personal} onFilter={onFilter} />);
    expect(screen.getByRole("searchbox")).toBeEnabled();
    expect(screen.getByText("내 상담 이력을 확인하고 있어요.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "로그인" })).not.toBeInTheDocument();
    await screen.findByRole("link", { name: "진로" });
    expect(mocks.pub).not.toHaveBeenCalled();
    expect(mocks.signed).not.toHaveBeenCalled();

    mocks.authLoading = false;
    mocks.signed.mockResolvedValue({ ...result, actorId: "owner-a" });
    view.rerender(<UnifiedSearchPage filters={personal} onFilter={onFilter} />);
    expect(screen.getByRole("checkbox", { name: "내가 상담한 선생님" })).toBeChecked();
    await screen.findByRole("link", { name: "나의 비공개 질문" });
    expect(mocks.signed).toHaveBeenCalledWith({ data: personal });
    expect(mocks.pub).not.toHaveBeenCalled();
  });
  it("opens the public counselor rankings from search with no query or personal history", async () => {
    mocks.user = null;
    render(<UnifiedSearchPage filters={{ query: "", group: "all", page: 1 }} onFilter={vi.fn()} />);
    expect(screen.getByRole("link", { name: "인기 선생님 순위 보기" })).toHaveAttribute(
      "href",
      "/#home-rankings",
    );
    await screen.findByRole("link", { name: "진로" });
    expect(mocks.signed).not.toHaveBeenCalled();
    expect(mocks.pub).not.toHaveBeenCalled();
  });
  it("shows public counselor vacation and keeps the same filtered detail return without extra card calls", async () => {
    mocks.user = null;
    const selected: SearchFilters = {
      ...filters,
      group: "counselors",
      page: 3,
      region: "서울",
      sort: "reviews",
    };
    mocks.pub.mockResolvedValue({
      ...result,
      group: "counselors",
      groups: [
        {
          kind: "counselors",
          page: 3,
          size: 10,
          total: 21,
          items: [
            {
              id,
              title: "휴가 선생님",
              summary: "소개",
              href: `/counselors/${id}`,
              private: false,
              vacation: {
                state: "active",
                startsAt: "2026-11-06T00:00:00Z",
                endsAt: "2026-11-06T01:00:00Z",
                asOf: "2026-11-06T00:30:00Z",
                nextBoundary: "2026-11-06T01:00:00Z",
              },
            },
          ],
        },
      ],
    });
    render(<UnifiedSearchPage filters={selected} onFilter={vi.fn()} />);
    expect(await screen.findByText("휴가 중")).toBeVisible();
    const link = new URL(
      screen.getByRole("link", { name: "휴가 일정 보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(link.pathname).toBe(`/counselors/${id}`);
    expect(link.hash).toBe("#vacation");
    expect(link.searchParams.get("query")).toBe("고민");
    expect(link.searchParams.get("page")).toBe("3");
    expect(link.searchParams.get("region")).toBe("서울");
    expect(link.searchParams.get("searchGroup")).toBe("counselors");
    expect(mocks.pub).toHaveBeenCalledTimes(1);
    expect(mocks.signed).not.toHaveBeenCalled();
    expect(mocks.catalog).toHaveBeenCalledTimes(1); // Existing concern filters, not a card read.
  });
  it("selects and clears personal counselors while retaining filters and resetting page", async () => {
    const onFilter = vi.fn();
    const initial = {
      ...filters,
      group: "counselors" as const,
      page: 3,
      region: "서울",
      sort: "rating" as const,
    };
    const view = render(<UnifiedSearchPage filters={initial} onFilter={onFilter} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "내가 상담한 선생님" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, consulted: true, page: 1 });
    mocks.signed.mockResolvedValue({ ...result, actorId: "owner-a" });
    view.rerender(
      <UnifiedSearchPage filters={{ ...initial, consulted: true }} onFilter={onFilter} />,
    );
    await screen.findByRole("link", { name: "나의 비공개 질문" });
    fireEvent.click(screen.getByRole("checkbox", { name: "내가 상담한 선생님" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, page: 1 });
  });
  it("offers an exact login return for guests and never calls public search with a personal selection", async () => {
    mocks.user = null;
    const personal = {
      ...filters,
      consulted: true as const,
      group: "counselors" as const,
      page: 2,
      region: "서울",
      sort: "reviews" as const,
    };
    const onFilter = vi.fn();
    render(<UnifiedSearchPage filters={personal} onFilter={onFilter} />);
    await screen.findByText("상담한 선생님을 보려면 로그인해 주세요.");
    const href = new URL(
      screen.getByRole("link", { name: "로그인" }).getAttribute("href")!,
      "https://local.invalid",
    );
    const back = new URL(href.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(back.pathname).toBe("/search");
    expect(Object.fromEntries(back.searchParams)).toMatchObject({
      query: "고민",
      group: "counselors",
      page: "2",
      consulted: "true",
      region: "서울",
      sort: "reviews",
    });
    expect(mocks.pub).not.toHaveBeenCalled();
    expect(mocks.signed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "전체 선생님 보기" }));
    expect(onFilter).toHaveBeenLastCalledWith({
      ...filters,
      group: "counselors",
      region: "서울",
      sort: "reviews",
    });
  });
  it("drops former-account and failed-auth personal results immediately, including late completion", async () => {
    let finish!: (value: SearchResult) => void;
    mocks.signed.mockImplementationOnce(
      () =>
        new Promise<SearchResult>((resolve) => {
          finish = resolve;
        }),
    );
    const personal = { ...filters, consulted: true as const };
    const view = render(<UnifiedSearchPage filters={personal} onFilter={vi.fn()} />);
    await waitFor(() => expect(mocks.signed).toHaveBeenCalledTimes(1));
    mocks.user = { id: "owner-b" };
    mocks.signed.mockResolvedValue({ ...result, actorId: "owner-b", groups: [] });
    view.rerender(<UnifiedSearchPage filters={personal} onFilter={vi.fn()} />);
    await waitFor(() => expect(mocks.signed).toHaveBeenCalledTimes(2));
    await act(async () => finish({ ...result, actorId: "owner-a" }));
    expect(screen.queryByText("나의 비공개 질문")).not.toBeInTheDocument();
    mocks.authError = "session expired";
    view.rerender(<UnifiedSearchPage filters={personal} onFilter={vi.fn()} />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("link", { name: "로그인" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "내 상담 이력 연결 재시도" }));
    expect(mocks.retry).toHaveBeenCalledOnce();
    expect(mocks.pub).not.toHaveBeenCalled();
    expect(mocks.signed).toHaveBeenCalledTimes(2);
  });
  it("rejects a different actor response even when the component still has an account", async () => {
    mocks.signed.mockResolvedValue({ ...result, actorId: "owner-b" });
    render(<UnifiedSearchPage filters={{ ...filters, consulted: true }} onFilter={vi.fn()} />);
    await screen.findByRole("alert");
    expect(screen.queryByText("나의 비공개 질문")).not.toBeInTheDocument();
    expect(mocks.pub).not.toHaveBeenCalled();
  });
  it("selects a popular fixed concern into results, preserving URL filters and restoring history", async () => {
    mocks.popular.mockResolvedValue({
      days: 7,
      minimumMembers: 5,
      items: [{ topic: "진로" }],
      computedAt: "2026-11-01T15:00:00Z",
      windowStart: "2026-10-27",
      windowEnd: "2026-11-02",
      timeZone: "Asia/Seoul",
    });
    const onFilter = vi.fn();
    const initial: SearchFilters = {
      query: "이전 검색",
      group: "questions",
      page: 3,
      region: "서울",
      concern: "연애",
      sort: "rating",
      online: true,
      coupons: true,
    };
    const view = render(<UnifiedSearchPage filters={initial} onFilter={onFilter} />);
    const region = screen.getByRole("region", { name: "최근 인기 고민" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "입력 중 비공개 문구" } });
    fireEvent.click(await within(region).findByRole("button", { name: "1위 진로" }));
    const selected = { ...initial, query: "진로", page: 1 };
    expect(onFilter).toHaveBeenCalledExactlyOnceWith(selected);
    expect(screen.getByRole("searchbox")).toHaveValue("진로");
    view.rerender(<UnifiedSearchPage filters={selected} onFilter={onFilter} />);
    await waitFor(() => expect(mocks.signed).toHaveBeenLastCalledWith({ data: selected }));
    view.rerender(<UnifiedSearchPage filters={initial} onFilter={onFilter} />);
    await waitFor(() => expect(screen.getByRole("searchbox")).toHaveValue("이전 검색"));
    expect(mocks.signed).toHaveBeenLastCalledWith({ data: initial });
    expect(mocks.popular).toHaveBeenCalledWith({ fetch: publicServerFnFetch });
  });
  it("keeps normal search working during a public popularity failure and retries independently", async () => {
    mocks.user = null;
    mocks.popular.mockRejectedValueOnce(new Error("unavailable"));
    const onFilter = vi.fn();
    render(
      <UnifiedSearchPage filters={{ query: "", group: "all", page: 1 }} onFilter={onFilter} />,
    );
    const region = screen.getByRole("region", { name: "최근 인기 고민" });
    await within(region).findByRole("alert");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "내 개인 검색" } });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(onFilter).toHaveBeenCalledWith({ query: "내 개인 검색", group: "all", page: 1 });
    mocks.popular.mockResolvedValueOnce({ days: 7, minimumMembers: 5, items: [{ topic: "가족" }] });
    fireEvent.click(within(region).getByRole("button", { name: "인기 고민 다시 불러오기" }));
    await within(region).findByRole("button", { name: "1위 가족" });
    expect(screen.getByRole("searchbox")).toHaveValue("내 개인 검색");
    expect(mocks.signed).not.toHaveBeenCalled();
  });
  it("connects actual catalog tags even before a search, keeping the query and valid destination filters", async () => {
    const onFilter = vi.fn();
    const next = {
      query: "차분한",
      group: "questions" as const,
      page: 7,
      region: "서울",
      sort: "rating" as const,
      online: true,
    };
    render(<UnifiedSearchPage filters={next} onFilter={onFilter} />);
    const topics = screen.getByRole("region", { name: "고민으로 선생님 찾기" });
    const href = new URL(
      (await within(topics).findByRole("link", { name: "연애" })).getAttribute("href")!,
      "http://local.invalid",
    );
    expect(href.pathname).toBe("/counselors");
    expect(Object.fromEntries(href.searchParams)).toMatchObject({
      query: "차분한",
      concern: "연애",
      region: "서울",
      sort: "rating",
      online: "true",
      page: "1",
    });
    expect(href.searchParams.has("group")).toBe(false);
    expect(within(topics).queryByRole("link", { name: "사랑" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "새 검색" } });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(onFilter).toHaveBeenCalledWith({ ...next, query: "새 검색", page: 1 });
  });
  it("does not manufacture concern links while actual topics are empty or unavailable", async () => {
    mocks.catalog.mockResolvedValueOnce({
      items: [],
      concerns: [],
      regions: [],
      total: 0,
      size: 1,
      page: 1,
    });
    const view = render(
      <UnifiedSearchPage filters={{ query: "", group: "all", page: 1 }} onFilter={vi.fn()} />,
    );
    await screen.findByText("등록된 고민 주제가 없어요.");
    expect(
      within(screen.getByRole("region", { name: "고민으로 선생님 찾기" })).queryByRole("link"),
    ).not.toBeInTheDocument();
    view.unmount();
    mocks.catalog.mockRejectedValueOnce(new Error("고민 주제를 불러오지 못했어요."));
    render(<UnifiedSearchPage filters={{ query: "", group: "all", page: 1 }} onFilter={vi.fn()} />);
    await screen.findByRole("alert");
    expect(screen.queryByText("등록된 고민 주제가 없어요.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await screen.findByRole("link", { name: "진로" });
  });
  it("groups results, connects more/paging, and restores the URL query on history navigation", async () => {
    const onFilter = vi.fn();
    const view = render(<UnifiedSearchPage filters={filters} onFilter={onFilter} />);
    expect(await screen.findByRole("link", { name: "나의 비공개 질문" })).toHaveAttribute(
      "href",
      `/questions/${id}`,
    );
    fireEvent.click(screen.getByRole("button", { name: "고민 Q&A 더보기" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...filters, group: "questions" });
    view.rerender(
      <UnifiedSearchPage filters={{ ...filters, group: "questions" }} onFilter={onFilter} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "다음" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...filters, group: "questions", page: 2 });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "미제출 검색어" } });
    view.rerender(
      <UnifiedSearchPage
        filters={{ query: "이전 검색", group: "all", page: 1 }}
        onFilter={onFilter}
      />,
    );
    await waitFor(() => expect(screen.getByRole("searchbox")).toHaveValue("이전 검색"));
    fireEvent.click(screen.getByRole("button", { name: "지우기" }));
    expect(onFilter).toHaveBeenLastCalledWith({ query: "", group: "all", page: 1 });
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });
  it("connects counselor conditions, preview-more and server paging without hiding unmatched items in the browser", async () => {
    const counselor = {
      id,
      title: "합성 선생님",
      summary: "서울 · 진로",
      href: `/counselors/${id}`,
      private: false,
    };
    mocks.user = null;
    mocks.pub.mockResolvedValue({
      query: "고민",
      group: "all",
      groups: [{ kind: "counselors", total: 25, page: 1, size: 12, items: [counselor] }],
    });
    const onFilter = vi.fn(),
      initial: SearchFilters = {
        ...filters,
        region: "서울",
        concern: "진로",
        sort: "rating",
        online: true,
      };
    const view = render(<UnifiedSearchPage filters={initial} onFilter={onFilter} />);
    expect(await screen.findByRole("link", { name: "합성 선생님" })).toHaveAttribute(
      "href",
      expect.stringContaining("searchGroup=all"),
    );
    expect(screen.getByRole("heading", { name: "상담사 25" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "상담사 더보기" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, group: "counselors" });
    fireEvent.change(screen.getByRole("combobox", { name: "고민 주제" }), {
      target: { value: "연애" },
    });
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, concern: "연애", page: 1 });
    fireEvent.click(screen.getByRole("checkbox", { name: "쿠폰" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, coupons: true, page: 1 });
    fireEvent.click(screen.getByRole("checkbox", { name: "상담노트 지원" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, noteSupport: true, page: 1 });
    fireEvent.change(screen.getByRole("combobox", { name: "정렬" }), {
      target: { value: "price_asc" },
    });
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, sort: "price_asc", page: 1 });
    const next = { ...initial, group: "counselors" as const, page: 2, noteSupport: true };
    mocks.pub.mockResolvedValue({
      query: "고민",
      group: "counselors",
      groups: [{ kind: "counselors", total: 25, page: 2, size: 12, items: [counselor] }],
    });
    view.rerender(<UnifiedSearchPage filters={next} onFilter={onFilter} />);
    await screen.findByText("2 / 3 페이지 · 25개");
    expect(screen.getByRole("checkbox", { name: "상담노트 지원" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "상담노트 지원" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...initial, group: "counselors", page: 1 });
    expect(mocks.pub).toHaveBeenLastCalledWith({ data: next, fetch: publicServerFnFetch });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...next, page: 3 });
    fireEvent.click(screen.getByRole("button", { name: "조건 초기화" }));
    expect(onFilter).toHaveBeenLastCalledWith({ query: "고민", group: "counselors", page: 1 });
    view.rerender(
      <UnifiedSearchPage
        filters={{ ...initial, group: "community", page: 1 }}
        onFilter={onFilter}
      />,
    );
    expect(screen.queryByRole("region", { name: "상담사 검색 조건" })).not.toBeInTheDocument();
  });
  it("preserves an unknown tag and distinguishes an empty page from no results", async () => {
    mocks.pub.mockResolvedValue({
      query: "고민",
      group: "counselors",
      groups: [{ kind: "counselors", total: 13, page: 3, size: 12, items: [] }],
    });
    mocks.user = null;
    const data: SearchFilters = {
      query: "고민",
      group: "counselors",
      page: 3,
      concern: "없는 주제",
    };
    render(<UnifiedSearchPage filters={data} onFilter={vi.fn()} />);
    await screen.findByText("이 페이지에는 결과가 없어요.");
    expect(screen.getByRole("combobox", { name: "고민 주제" })).toHaveValue("없는 주제");
    expect(mocks.pub).toHaveBeenCalledWith({ data, fetch: publicServerFnFetch });
    expect(screen.queryByText("검색 결과가 없어요.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "이전" })).toBeEnabled();
  });
  it("shows load failure separately from no matches and retains the query for retry", async () => {
    mocks.signed.mockRejectedValueOnce(new Error("검색 결과를 불러오지 못했어요."));
    render(<UnifiedSearchPage filters={filters} onFilter={vi.fn()} />);
    await screen.findByRole("alert");
    expect(screen.queryByText("검색 결과가 없어요.")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("고민");
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await screen.findByRole("link", { name: "나의 비공개 질문" });
  });
  it("clears private summaries on account change and ignores an old request that finishes late", async () => {
    let finish!: (value: SearchResult) => void;
    mocks.signed.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<UnifiedSearchPage filters={filters} onFilter={vi.fn()} />);
    await waitFor(() => expect(mocks.signed).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "비공개 검색 초안" } });
    mocks.user = null;
    view.rerender(<UnifiedSearchPage filters={filters} onFilter={vi.fn()} />);
    expect(screen.getByRole("searchbox")).toHaveValue(filters.query);
    await screen.findByText("검색 결과가 없어요.");
    await act(async () => finish(result));
    expect(screen.queryByText("비공개 요약")).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "고민 Q&A 검색 결과" })).queryByRole("link"),
    ).not.toBeInTheDocument();
  });
});
