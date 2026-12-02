import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "@/lib/request-feedback";
import type {
  OwnLibraryReview,
  OwnReviewQuery,
  ReviewLibraryPage,
} from "@/lib/review-library.types";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  own: vi.fn(),
  public: vi.fn(),
  highlights: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, unknown>;
    children: ReactNode;
  }) => (
    <a
      href={
        to +
        (search
          ? "?" +
            new URLSearchParams(
              Object.entries(search)
                .filter(([, v]) => v !== null && v !== undefined)
                .map(([k, v]) => [k, String(v)]),
            ).toString()
          : "")
      }
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/review-library.functions", () => ({
  getMyReviewLibraryFn: mocks.own,
  getReviewLibraryFn: mocks.public,
  getReviewHighlightsFn: mocks.highlights,
}));
vi.mock("@/lib/community.functions", () => ({ deleteBookingReviewFn: mocks.remove }));
vi.mock("./tarotist-reviews", () => ({
  BookingReviewEntry: ({ bookingId }: { bookingId: string }) => (
    <div>
      <button data-testid="existing-review-editor">{bookingId}</button>
      <input aria-label="미저장 후기" defaultValue="" />
    </div>
  ),
}));
vi.mock("./review-extension-panels", () => ({
  ReviewExtensionText: ({ value }: { value: OwnLibraryReview }) =>
    value.followup ? <p>{value.followup.body}</p> : null,
  ReviewExtensionForm: () => <p>후속 후기 작성</p>,
}));
import { MyReviewLibraryPage, PublicReviewLibraryPage } from "./review-library";
import { ReviewHighlights } from "./review-highlights";
const item: OwnLibraryReview = {
  id: "review-a",
  bookingId: "booking-a",
  tarotistId: "counselor-a",
  tarotistName: "합성 상담사",
  tarotistActive: true,
  publicAlias: "상담고객 합성",
  rating: 1,
  body: "합성 후기 본문",
  createdAt: "2026-10-27T00:00:00Z",
  reply: null,
  repliedAt: null,
  hidden: false,
  canEdit: true,
  helpfulCount: 2,
  helpfulByMe: false,
  followup: {
    body: "합성 후속 경험",
    createdAt: "2026-10-27T01:00:00Z",
    updatedAt: "2026-10-27T01:00:00Z",
  },
};
const empty: ReviewLibraryPage<OwnLibraryReview> = { items: [], total: 0, page: 1, size: 10 };
const ownEmpty = { ...empty, actorId: "owner-a" };
function OwnPageHarness() {
  const [query, onQuery] = useState<OwnReviewQuery>({ filter: "all", page: 1 });
  return <MyReviewLibraryPage query={query} onQuery={onQuery} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.own.mockResolvedValue({ ...ownEmpty, items: [item], total: 1 });
  mocks.public.mockResolvedValue({ ...empty, items: [item], total: 1 });
  mocks.highlights.mockResolvedValue({ helpful: [item], followups: [item] });
  mocks.remove.mockResolvedValue({ deleted: true });
});
describe("review libraries with caller-function mocks", () => {
  it("separates regular and followup more links and preserves only valid counselor and concern", async () => {
    const tarotistId = "12345678-1234-4000-8000-123456789abc";
    const view = render(<ReviewHighlights tarotistId={tarotistId} concern="연애" />);
    await screen.findByRole("heading", { name: "최근 후속 후기" });
    const normal = new URL(
      screen.getByRole("link", { name: "전체보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    const followup = new URL(
      screen.getByRole("link", { name: "후속 후기 더보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(normal.searchParams.get("mode")).toBe("all");
    expect(Object.fromEntries(followup.searchParams)).toEqual({
      tarotistId,
      concern: "연애",
      mode: "followup",
      page: "1",
    });
    expect(mocks.highlights).toHaveBeenLastCalledWith({ data: { tarotistId, concern: "연애" } });
    mocks.highlights.mockResolvedValue({ helpful: [], followups: [] });
    view.rerender(<ReviewHighlights tarotistId={tarotistId} concern="invented" />);
    await screen.findByText("아직 후속 후기가 없어요.");
    const empty = new URL(
      screen.getByRole("link", { name: "후속 후기 더보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(empty.searchParams.get("mode")).toBe("followup");
    expect(empty.searchParams.get("tarotistId")).toBe(tarotistId);
    expect(empty.searchParams.get("concern")).toBe("");
  });
  it("keeps the question return destination separate from review filters and rejects external return", async () => {
    const query = {
      tarotistId: "12345678-1234-4000-8000-123456789abc",
      mode: "followup" as const,
      concern: "" as const,
      style: "" as const,
      page: 1,
    };
    const from = "/question-requests?scope=all&kind=choice&page=2&position=500";
    const view = render(
      <PublicReviewLibraryPage query={query} onQuery={() => {}} questionReturn={from} />,
    );
    await screen.findByText("합성 후속 경험");
    expect(screen.getByRole("link", { name: "질문으로 돌아가기" })).toHaveAttribute("href", from);
    expect(mocks.public).toHaveBeenCalledWith({ data: query });
    view.rerender(
      <PublicReviewLibraryPage
        query={query}
        onQuery={() => {}}
        questionReturn="https://evil.invalid"
      />,
    );
    expect(screen.queryByRole("link", { name: "질문으로 돌아가기" })).not.toBeInTheDocument();
  });
  it("requires login for the private library and preserves the return destination", () => {
    mocks.user = null;
    render(<OwnPageHarness />);
    expect(screen.getByRole("link", { name: "로그인" })).toBeVisible();
    expect(mocks.own).not.toHaveBeenCalled();
  });
  it("keeps the requested private filter and page in the login link without reading guest reviews", () => {
    mocks.user = null;
    render(<MyReviewLibraryPage query={{ filter: "hidden", page: 2 }} onQuery={vi.fn()} />);
    const link = screen.getByRole("link", { name: "로그인" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe("/my-reviews?filter=hidden&page=2");
    expect(mocks.own).not.toHaveBeenCalled();
  });
  it("provides a filter-preserving exit after the last review on page two disappears", async () => {
    mocks.own.mockResolvedValue({ ...ownEmpty, page: 2, total: 10 });
    const onQuery = vi.fn();
    render(<MyReviewLibraryPage query={{ filter: "followup", page: 2 }} onQuery={onQuery} />);
    await screen.findByText("내 후기 10개");
    fireEvent.click(screen.getByRole("button", { name: "첫 페이지로" }));
    expect(onQuery).toHaveBeenCalledWith({ filter: "followup", page: 1 }, true);
  });
  it("offers the first page for a truly empty deep link without claiming another page has reviews", async () => {
    mocks.own.mockResolvedValue({ ...ownEmpty, page: 7 });
    render(<MyReviewLibraryPage query={{ filter: "hidden", page: 7 }} onQuery={vi.fn()} />);
    expect(await screen.findByText("아직 해당하는 후기가 없어요.")).toBeVisible();
    expect(screen.queryByText("이 페이지에 후기가 없어요.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "첫 페이지로" })).toBeVisible();
  });
  it("keeps the valid last page and does not offer page 10001 even for a larger total", async () => {
    mocks.own.mockResolvedValue({ ...ownEmpty, page: 10000, total: 100003, items: [item] });
    render(<MyReviewLibraryPage query={{ filter: "all", page: 10000 }} onQuery={vi.fn()} />);
    expect(await screen.findByText(item.body)).toBeVisible();
    expect(screen.queryByRole("button", { name: "첫 페이지로" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "이전" })).toBeEnabled();
  });
  it("discards a late out-of-range reply, rejects a wrong actor and leaves retry on the same selected page", async () => {
    let release!: (value: typeof ownEmpty) => void;
    mocks.own.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const onQuery = vi.fn();
    const props = { filter: "hidden" as const, page: 2 };
    const view = render(
      <MyReviewLibraryPage query={{ filter: "followup", page: 3 }} onQuery={onQuery} />,
    );
    await waitFor(() => expect(mocks.own).toHaveBeenCalledOnce());
    mocks.user = { id: "owner-b" };
    mocks.own.mockResolvedValueOnce({ ...ownEmpty, page: 2, total: 11, items: [item] });
    view.rerender(<MyReviewLibraryPage query={props} onQuery={onQuery} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("다시 로그인");
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    const login = screen.getByRole("link", { name: "로그인" });
    expect(
      new URL(login.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe("/my-reviews?filter=hidden&page=2");
    await act(async () => release({ ...ownEmpty, page: 3, total: 1 }));
    expect(screen.queryByRole("button", { name: "첫 페이지로" })).not.toBeInTheDocument();
    expect(screen.queryByText("아직 해당하는 후기가 없어요.")).not.toBeInTheDocument();
    mocks.own.mockResolvedValue({ ...ownEmpty, actorId: "owner-b", page: 2, total: 1 });
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByRole("button", { name: "첫 페이지로" })).toBeVisible();
    expect(onQuery).not.toHaveBeenCalled();
  });
  it("shows own hidden/followup state and reuses the existing booking editor", async () => {
    mocks.own.mockResolvedValue({ ...ownEmpty, items: [{ ...item, hidden: true }], total: 1 });
    render(<OwnPageHarness />);
    expect(await screen.findByTestId("existing-review-editor")).toHaveTextContent(item.bookingId);
    expect(screen.getByText(/운영 검토로 비공개/)).toHaveTextContent("후속 후기 있음");
    fireEvent.change(screen.getByRole("combobox", { name: "후기 보기" }), {
      target: { value: "followup" },
    });
    await waitFor(() =>
      expect(mocks.own).toHaveBeenLastCalledWith({
        data: { filter: "followup", page: 1, expectedActorId: "owner-a" },
      }),
    );
  });
  it("masks account changes and discards a late private response after logout", async () => {
    let resolveOld!: (value: ReviewLibraryPage<OwnLibraryReview>) => void;
    mocks.own.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const view = render(<OwnPageHarness />);
    await waitFor(() => expect(mocks.own).toHaveBeenCalledOnce());
    mocks.user = { id: "owner-b" };
    mocks.own.mockResolvedValue({ ...ownEmpty, actorId: "owner-b" });
    view.rerender(<OwnPageHarness />);
    await screen.findByText("아직 해당하는 후기가 없어요.");
    await act(async () => resolveOld({ ...ownEmpty, items: [item], total: 1 }));
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    mocks.user = null;
    view.rerender(<OwnPageHarness />);
    expect(screen.queryByTestId("my-review-card")).not.toBeInTheDocument();
  });
  it("shows authentication failure without fake empty state or automatic retry", async () => {
    mocks.own.mockRejectedValue(new Error(AUTHENTICATION_REQUIRED_MESSAGE));
    render(<OwnPageHarness />);
    expect(await screen.findByRole("alert")).toHaveTextContent("다시 로그인");
    expect(screen.queryByText("아직 해당하는 후기가 없어요.")).not.toBeInTheDocument();
    expect(mocks.own).toHaveBeenCalledOnce();
  });
  it("keeps review text inert and retains route-backed public filters when paging", async () => {
    const body = "<img src=x onerror=alert(1)>";
    mocks.public.mockResolvedValue({ ...empty, items: [{ ...item, body }], total: 21, page: 2 });
    const onQuery = vi.fn();
    render(
      <PublicReviewLibraryPage
        query={{ tarotistId: null, mode: "followup", concern: "연애", style: "공감하는", page: 2 }}
        onQuery={onQuery}
      />,
    );
    expect(await screen.findByText(body)).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(onQuery).toHaveBeenCalledWith({
      tarotistId: null,
      mode: "followup",
      concern: "연애",
      style: "공감하는",
      page: 3,
    });
    fireEvent.change(screen.getByRole("combobox", { name: "고민" }), { target: { value: "직장" } });
    expect(onQuery).toHaveBeenLastCalledWith({
      tarotistId: null,
      mode: "followup",
      concern: "직장",
      style: "공감하는",
      page: 1,
    });
  });
  it("changes the server-backed style at page one while preserving mode, counselor and concern", async () => {
    const onQuery = vi.fn();
    const query = {
      tarotistId: "11111111-1111-4111-8111-111111111111",
      mode: "helpful" as const,
      concern: "연애" as const,
      style: "" as const,
      page: 3,
    };
    render(<PublicReviewLibraryPage query={query} onQuery={onQuery} />);
    await screen.findByText(item.body);
    const filter = screen.getByRole("combobox", { name: "상담 스타일" });
    expect(
      Array.from((filter as HTMLSelectElement).options).map((option) => option.textContent),
    ).toEqual(["전체 스타일", "차분한", "직설적인", "공감하는", "구체적인"]);
    fireEvent.change(filter, { target: { value: "구체적인" } });
    expect(onQuery).toHaveBeenLastCalledWith({ ...query, style: "구체적인", page: 1 });
    expect(mocks.public).toHaveBeenCalledWith({ data: query });
  });
  it("discards late results from a previous style and distinguishes a failed read from zero matches", async () => {
    let resolveOld!: (value: ReviewLibraryPage<OwnLibraryReview>) => void;
    mocks.public.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const query = {
      tarotistId: null,
      mode: "all" as const,
      concern: "" as const,
      style: "차분한" as const,
      page: 1,
    };
    const view = render(<PublicReviewLibraryPage query={query} onQuery={() => {}} />);
    await waitFor(() => expect(mocks.public).toHaveBeenCalledOnce());
    mocks.public.mockResolvedValue(empty);
    view.rerender(
      <PublicReviewLibraryPage query={{ ...query, style: "직설적인" }} onQuery={() => {}} />,
    );
    await screen.findByText("조건에 맞는 후기가 없어요.");
    await act(async () =>
      resolveOld({
        ...empty,
        items: [item],
        total: 1,
        styleCounts: { all: 999, styles: { 차분한: 999, 직설적인: 0, 공감하는: 0, 구체적인: 0 } },
      }),
    );
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "차분한" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /999/ })).not.toBeInTheDocument();
    expect(screen.getByText("후기 0개")).toBeVisible();
    mocks.public.mockRejectedValue(new Error("private SQL diagnostic"));
    view.rerender(
      <PublicReviewLibraryPage query={{ ...query, style: "공감하는" }} onQuery={() => {}} />,
    );
    await screen.findByRole("alert");
    expect(screen.queryByText("조건에 맞는 후기가 없어요.")).not.toBeInTheDocument();
    expect(screen.queryByText("후기 0개")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("private SQL diagnostic");
  });
  it("shows server style counts separately from selected total without summing overlapping tags", async () => {
    mocks.public.mockResolvedValue({
      ...empty,
      items: [item],
      total: 6,
      styleCounts: { all: 12, styles: { 차분한: 6, 직설적인: 4, 공감하는: 5, 구체적인: 0 } },
    });
    const onQuery = vi.fn();
    render(
      <PublicReviewLibraryPage
        query={{ tarotistId: null, mode: "all", concern: "연애", style: "차분한", page: 1 }}
        onQuery={onQuery}
      />,
    );
    await screen.findByRole("option", { name: "전체 스타일 (12)" });
    for (const label of ["차분한 (6)", "직설적인 (4)", "공감하는 (5)", "구체적인 (0)"])
      expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
    expect(screen.getByText("후기 6개")).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "상담 스타일" }), {
      target: { value: "직설적인" },
    });
    expect(onQuery).toHaveBeenLastCalledWith({
      tarotistId: null,
      mode: "all",
      concern: "연애",
      style: "직설적인",
      page: 1,
    });
  });
  it("labels selected reviews by their actual ordering and keeps the selection explanation in a disclosure", async () => {
    render(<ReviewHighlights tarotistId={item.tarotistId} />);
    expect(await screen.findByRole("heading", { name: "도움이 된 후기" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "최근 후속 후기" })).toBeVisible();
    expect(
      screen.getByText(/도움이 된 후기는 도움이 돼요를 1개 이상/).closest("details"),
    ).not.toHaveAttribute("open");
    expect(screen.getByRole("link", { name: "전체보기" })).toBeVisible();
    expect(document.body.textContent).not.toMatch(/RPC|SQL|PASS|BLOCKED|최고 적중/);
  });
  it("requires explicit confirmation to delete an owned review after a refund and keeps it visible when deletion fails", async () => {
    mocks.own.mockResolvedValue({ ...ownEmpty, items: [{ ...item, canEdit: false }], total: 1 });
    mocks.remove.mockRejectedValueOnce(new Error("다시 로그인해 주세요."));
    render(<OwnPageHarness />);
    fireEvent.click(await screen.findByRole("button", { name: "후기 삭제" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("최소 기록은 남아요");
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await screen.findByRole("alert");
    expect(screen.getByText(item.body)).toBeVisible();
    expect(mocks.remove).toHaveBeenCalledWith({ data: { bookingId: item.bookingId } });
  });
  it("keeps an unsaved editor mounted during same-account focus refresh and then masks it when the account changes", async () => {
    const view = render(<OwnPageHarness />);
    const input = await screen.findByRole("textbox", { name: "미저장 후기" });
    fireEvent.change(input, { target: { value: "아직 저장하지 않은 글" } });
    let resolveRefresh!: (value: ReviewLibraryPage<OwnLibraryReview>) => void;
    mocks.own.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    fireEvent.focus(window);
    await waitFor(() => expect(mocks.own).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("textbox", { name: "미저장 후기" })).toHaveValue(
      "아직 저장하지 않은 글",
    );
    await act(async () => resolveRefresh({ ...ownEmpty, items: [item], total: 1 }));
    expect(screen.getByRole("textbox", { name: "미저장 후기" })).toHaveValue(
      "아직 저장하지 않은 글",
    );
    mocks.user = { id: "owner-b" };
    mocks.own.mockResolvedValue({ ...ownEmpty, actorId: "owner-b" });
    view.rerender(<OwnPageHarness />);
    expect(screen.queryByRole("textbox", { name: "미저장 후기" })).not.toBeInTheDocument();
  });
});
