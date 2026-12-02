import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  profile: vi.fn(),
  reviews: vi.fn(),
  leaders: vi.fn(),
  popular: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: mocks.profile }));
vi.mock("@/lib/community.functions", () => ({ getTarotistReviewsFn: mocks.reviews }));
vi.mock("@/lib/questions.functions", () => ({
  questionLeadersFn: mocks.leaders,
  listQuestionsFn: mocks.popular,
}));
vi.mock("@/components/support-ui", () => ({
  supportPanel: "panel",
  SupportLoadState: ({
    loading,
    error,
    reload,
  }: {
    loading: boolean;
    error: string | null;
    reload: () => void;
  }) => (
    <>
      {loading && <p>로딩</p>}
      {error && <button onClick={reload}>다시 불러오기</button>}
    </>
  ),
}));
import {
  QuestionCounselorPreview,
  QuestionParticipationLeaders,
  QuestionPopularPreview,
} from "./question-connections";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.profile.mockResolvedValue({
    name: "공개 상담사",
    introduction: "공개된 소개 본문",
    photoUrl: "https://example.invalid/public.jpg",
  });
  mocks.reviews.mockResolvedValue({
    items: [{ id: "review", rating: 4, body: "실제 공개 후기" }],
    stats: { count: 1 },
  });
  mocks.leaders.mockResolvedValue({ items: [], days: 30, minimumAuthors: 3 });
  mocks.popular.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });
});
describe("question public connections", () => {
  it("presents actual public reacted questions with bounded previous/next navigation", async () => {
    const base = {
      body: "공개 본문",
      visibility: "public",
      hidden: false,
      status: "open",
      reactionCount: 2,
      answerCount: 1,
    };
    mocks.popular.mockResolvedValue({
      items: [
        { ...base, id: "q1", title: "첫 질문" },
        { ...base, id: "private", title: "비밀 질문", visibility: "private" },
        { ...base, id: "hidden", title: "숨긴 질문", hidden: true },
        { ...base, id: "zero", title: "공감 없는 질문", reactionCount: 0 },
        { ...base, id: "q2", title: "다음 공개 질문", reactionCount: 1 },
      ],
    });
    render(<QuestionPopularPreview />);
    expect(await screen.findByRole("link", { name: "첫 질문" })).toHaveAttribute(
      "href",
      "/questions/q1",
    );
    expect(mocks.popular).toHaveBeenCalledWith({
      data: { query: "", kind: "all", access: "public", scope: "all", sort: "popular", page: 1 },
    });
    expect(screen.getByRole("button", { name: "이전 질문" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "다음 질문" }));
    expect(screen.getByRole("link", { name: "다음 공개 질문" })).toHaveAttribute(
      "href",
      "/questions/q2",
    );
    expect(screen.getByRole("button", { name: "다음 질문" })).toBeDisabled();
    expect(screen.getByText("2 / 2")).toBeVisible();
    for (const text of ["비밀 질문", "숨긴 질문", "공감 없는 질문", "첫 질문"])
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "이전 질문" }));
    expect(screen.getByRole("link", { name: "첫 질문" })).toBeVisible();
  });
  it("does not manufacture popular cards in an empty response and clears old cards after refresh failure", async () => {
    render(<QuestionPopularPreview />);
    await screen.findByText("아직 공감을 받은 공개 질문이 없어요.");
    expect(screen.queryByTestId("popular-question-card")).not.toBeInTheDocument();
    mocks.popular.mockResolvedValueOnce({
      items: [
        {
          id: "public",
          title: "공개 인기 질문",
          body: "본문",
          visibility: "public",
          hidden: false,
          status: "open",
          reactionCount: 1,
          answerCount: 0,
        },
      ],
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("공개 인기 질문");
    mocks.popular.mockRejectedValueOnce(new Error("일시 오류"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByRole("button", { name: "다시 불러오기" });
    expect(screen.queryByTestId("popular-question-card")).not.toBeInTheDocument();
  });
  it("loads a public counselor profile and real review only after expansion", async () => {
    render(<QuestionCounselorPreview counselorId="c1" />);
    expect(mocks.profile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "상담사 소개·후기 보기" }));
    await screen.findByText("공개된 소개 본문");
    expect(screen.getByAltText("공개 상담사 프로필")).toHaveAttribute(
      "src",
      "https://example.invalid/public.jpg",
    );
    expect(screen.getByText("실제 공개 후기")).toBeInTheDocument();
  });
  it("separates followup text and its filtered destination without double-counting rating", async () => {
    const counselor = "12345678-1234-4000-8000-123456789abc";
    const from = "/question-requests?scope=all&kind=choice&page=2&position=500";
    mocks.reviews.mockImplementation(({ data }) =>
      Promise.resolve({
        stats: { count: 1, averageRating: 4 },
        items: [
          {
            id: "review",
            rating: 4,
            body: "처음 작성한 내용",
            followup: data.followupOnly
              ? { body: "시간이 지난 뒤의 경험", createdAt: "2026-10-30T00:00:00Z" }
              : null,
          },
        ],
      }),
    );
    render(<QuestionCounselorPreview counselorId={counselor} returnTo={from} />);
    fireEvent.click(screen.getByRole("button", { name: "상담사 소개·후기 보기" }));
    await screen.findByText("시간이 지난 뒤의 경험");
    expect(screen.getAllByText("처음 작성한 내용")).toHaveLength(1);
    expect(screen.getAllByText("별점 4 / 5")).toHaveLength(1);
    expect(screen.getByText("공개 후기 1개")).toBeInTheDocument();
    expect(mocks.reviews).toHaveBeenCalledWith({
      data: {
        tarotistId: counselor,
        sort: "followup",
        page: 1,
        concern: "",
        style: "",
        followupOnly: true,
      },
    });
    const url = new URL(
      screen.getByRole("link", { name: "후속 후기 전체보기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(url.searchParams.get("mode")).toBe("followup");
    expect(url.searchParams.get("tarotistId")).toBe(counselor);
    expect(url.searchParams.get("questionReturn")).toBe(from);
  });
  it("does not rename ordinary reviews as followups when no followup exists", async () => {
    render(<QuestionCounselorPreview counselorId="c1" />);
    fireEvent.click(screen.getByRole("button", { name: "상담사 소개·후기 보기" }));
    await screen.findByText("아직 공개된 후속 후기가 없어요.");
    expect(screen.getAllByText("실제 공개 후기")).toHaveLength(1);
  });
  it("masks the previous counselor when a slow successor loads", async () => {
    const { rerender } = render(<QuestionCounselorPreview counselorId="c1" />);
    fireEvent.click(screen.getByRole("button", { name: "상담사 소개·후기 보기" }));
    await screen.findByText("공개된 소개 본문");
    let finish: (v: unknown) => void = () => {};
    mocks.profile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    rerender(<QuestionCounselorPreview counselorId="c2" />);
    expect(screen.queryByText("공개된 소개 본문")).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledTimes(2));
    await act(async () => {
      finish({ name: "다른 상담사", introduction: "다른 소개", photoUrl: null });
    });
    expect(await screen.findByText("다른 소개")).toBeInTheDocument();
  });
  it("keeps empty participation rankings honest and supports read retry", async () => {
    mocks.leaders.mockRejectedValueOnce(new Error("일시 오류"));
    render(<QuestionParticipationLeaders />);
    fireEvent.click(screen.getByRole("button", { name: /명예의 전당 보기/ }));
    fireEvent.click(await screen.findByRole("button", { name: "다시 불러오기" }));
    await screen.findByText("아직 집계 기준을 충족한 상담사가 없어요.");
    await waitFor(() => expect(mocks.leaders).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/1위/)).not.toBeInTheDocument();
  });
});
