import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "@/lib/request-feedback";
import type { OwnReview, ReviewPage } from "@/lib/community-types";

const mocks = vi.hoisted(() => ({
  user: { id: "10000000-0000-4000-8000-000000000001" },
  publicList: vi.fn(),
  own: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  report: vi.fn(),
  reply: vi.fn(),
  moderate: vi.fn(),
  counselor: vi.fn(),
  moderation: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("./review-highlights", () => ({ ReviewHighlights: () => null }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/community.functions", () => ({
  getTarotistReviewsFn: mocks.publicList,
  getMyBookingReviewFn: mocks.own,
  saveBookingReviewFn: mocks.save,
  deleteBookingReviewFn: mocks.remove,
  reportReviewFn: mocks.report,
  replyToReviewFn: mocks.reply,
  moderateReviewFn: mocks.moderate,
  getCounselorReviewsFn: mocks.counselor,
  getReviewModerationFn: mocks.moderation,
}));
vi.mock("@/lib/review-extensions.functions", () => ({
  getAuthenticatedReviewPageFn: mocks.publicList,
  getReviewExtensionsFn: vi.fn(async ({ data }: { data: { reviewId: string } }) => ({
    reviewId: data.reviewId,
    revision: 0,
    canEdit: true,
    hidden: false,
    concernTags: [],
    styleTags: [],
    followup: null,
    helpfulCount: 0,
    helpfulByMe: false,
  })),
  saveReviewMetadataFn: vi.fn(),
  saveReviewFollowupFn: vi.fn(),
  deleteReviewFollowupFn: vi.fn(),
  setReviewHelpfulFn: vi.fn(),
}));
import {
  BookingReviewEntry,
  ReviewModerationPanel,
  TarotistReviews,
  TarotistReviewWorkspace,
} from "./tarotist-reviews";

const bookingId = "30000000-0000-4000-8000-000000000001";
const tarotistId = "20000000-0000-4000-8000-000000000001";
const counselorReview = {
  id: bookingId,
  publicAlias: "고객",
  rating: 4,
  body: "기존 상담 후기",
  createdAt: "2026-10-01T00:00:00Z",
  reply: null,
  repliedAt: null,
  replyHistory: [],
  hidden: false,
};
it("keeps a counselor's reply draft across focus revalidation, then drops it on rejected access", async () => {
  const response = { actorId: mocks.user.id, items: [counselorReview], count: 1 };
  mocks.counselor.mockResolvedValue(response);
  render(<TarotistReviewWorkspace tarotistId={tarotistId} />);
  const label = "공식 답글 (1~1,000자)";
  fireEvent.change(await screen.findByLabelText(label), {
    target: { value: "작성 중인 공식 답글" },
  });
  let finish!: (v: unknown) => void;
  mocks.counselor.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  expect(screen.queryByText("기존 상담 후기")).not.toBeInTheDocument();
  await act(async () => finish(response));
  expect(await screen.findByLabelText(label)).toHaveValue("작성 중인 공식 답글");
  mocks.counselor.mockRejectedValueOnce(new Error("Not permitted"));
  fireEvent(window, new Event("focus"));
  await screen.findByRole("alert");
  expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  fireEvent(window, new Event("focus"));
  expect(await screen.findByLabelText(label)).toHaveValue("");
  expect(mocks.reply).not.toHaveBeenCalled();
});
it("retains typed text after a changed stored reply, and hides a mismatched actor's result", async () => {
  const response = { actorId: mocks.user.id, items: [counselorReview], count: 1 };
  mocks.counselor.mockResolvedValue(response);
  render(<TarotistReviewWorkspace tarotistId={tarotistId} />);
  const label = "공식 답글 (1~1,000자)";
  fireEvent.change(await screen.findByLabelText(label), { target: { value: "내 초안" } });
  mocks.counselor.mockResolvedValueOnce({
    ...response,
    items: [{ ...counselorReview, reply: "먼저 저장한 답글", repliedAt: "2026-10-02T00:00:00Z" }],
  });
  fireEvent(window, new Event("focus"));
  const reloadButton = await screen.findByRole("button", { name: "최신 답글 불러오기" });
  expect(screen.getByLabelText(label)).toHaveValue("내 초안");
  expect(screen.getByRole("button", { name: "공식 답글 저장" })).toBeDisabled();
  fireEvent.click(reloadButton);
  expect(screen.getByLabelText(label)).toHaveValue("먼저 저장한 답글");
  mocks.counselor.mockResolvedValueOnce({ ...response, actorId: "another-actor" });
  fireEvent(window, new Event("focus"));
  await screen.findByRole("alert");
  expect(screen.queryByText("기존 상담 후기")).not.toBeInTheDocument();
  expect(mocks.reply).not.toHaveBeenCalled();
});
const empty: ReviewPage = {
  items: [],
  stats: { count: 0, averageRating: null },
  distribution: [1, 2, 3, 4, 5].map((rating) => ({ rating, count: 0 })),
  page: 1,
  size: 10,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "10000000-0000-4000-8000-000000000001" };
  mocks.publicList.mockResolvedValue(empty);
  mocks.own.mockResolvedValue({ bookingId, review: null });
  mocks.save.mockResolvedValue({ id: "review", rating: 2, body: "정직한 후기", hidden: false });
  mocks.remove.mockResolvedValue({ deleted: true });
});

describe("review UI with caller-function mocks", () => {
  it("shows a re-login notice after rejected session without rendering invalid rating data or automatic retries", async () => {
    mocks.publicList.mockRejectedValue(new Error(AUTHENTICATION_REQUIRED_MESSAGE));
    render(<TarotistReviews tarotistId={tarotistId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(AUTHENTICATION_REQUIRED_MESSAGE);
    expect(screen.queryByText("아직 후기가 없습니다")).not.toBeInTheDocument();
    expect(mocks.publicList).toHaveBeenCalledOnce();
  });
  it("shows unavailable state rather than fake empty/rating, and retries safely", async () => {
    mocks.publicList.mockRejectedValueOnce(new Error("unavailable"));
    render(<TarotistReviews tarotistId={tarotistId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("불러오지 못했습니다");
    expect(screen.queryByText("아직 후기가 없습니다")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByText("아직 후기가 없습니다")).toBeInTheDocument();
    expect(mocks.publicList).toHaveBeenCalledTimes(2);
  });

  it("renders review text inertly and sends stable sort/page input", async () => {
    const injected = "<img src=x onerror=alert(1)>";
    mocks.publicList.mockResolvedValue({
      ...empty,
      stats: { count: 11, averageRating: 1 },
      items: [
        {
          id: "r",
          publicAlias: "상담고객 ABC",
          rating: 1,
          body: injected,
          createdAt: "2026-10-01T00:00:00Z",
          reply: null,
          repliedAt: null,
        },
      ],
    });
    const { container } = render(<TarotistReviews tarotistId={tarotistId} />);
    expect(await screen.findByText(injected)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    fireEvent.change(screen.getByLabelText("후기 정렬"), { target: { value: "lowest" } });
    await waitFor(() =>
      expect(mocks.publicList).toHaveBeenLastCalledWith({
        data: { tarotistId, sort: "lowest", page: 1 },
      }),
    );
    await screen.findByText(injected);
    fireEvent.click(screen.getByRole("button", { name: "다음 후기" }));
    await waitFor(() =>
      expect(mocks.publicList).toHaveBeenLastCalledWith({
        data: { tarotistId, sort: "lowest", page: 2 },
      }),
    );
  });

  it("requires a rating, retains failed-save draft and deletes only after explicit confirmation", async () => {
    mocks.save.mockRejectedValueOnce(new Error("database failed"));
    render(<BookingReviewEntry bookingId={bookingId} />);
    fireEvent.click(screen.getByRole("button", { name: "후기 작성·관리" }));
    const save = await screen.findByRole("button", { name: "후기 저장" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "2점" }));
    fireEvent.change(screen.getByLabelText("상담 후기 (선택, 최대 1,000자)"), {
      target: { value: "정직한 후기" },
    });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("저장하지 못했습니다");
    expect(screen.getByLabelText("상담 후기 (선택, 최대 1,000자)")).toHaveValue("정직한 후기");
    fireEvent.click(screen.getByRole("button", { name: "후기 저장" }));
    expect(await screen.findByText("후기를 저장했습니다.")).toBeInTheDocument();
    expect(mocks.save).toHaveBeenLastCalledWith({
      data: { bookingId, rating: 2, body: "정직한 후기" },
    });
    fireEvent.click(screen.getByRole("button", { name: "후기 삭제" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "후기 삭제 확인" })).toHaveTextContent(
      "최소 기록은 남습니다",
    );
    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    expect(await screen.findByText("후기 내용과 별점을 삭제했습니다.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "후기 저장" })).toBeDisabled();
  });

  it("discards an old account's late review response", async () => {
    let finishOld!: (value: { bookingId: string; review: OwnReview }) => void;
    mocks.own.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    );
    const { rerender } = render(<BookingReviewEntry bookingId={bookingId} />);
    fireEvent.click(screen.getByRole("button", { name: "후기 작성·관리" }));
    await waitFor(() => expect(mocks.own).toHaveBeenCalledTimes(1));
    mocks.user = { id: "10000000-0000-4000-8000-000000000002" };
    mocks.own.mockRejectedValueOnce(new Error("not owner"));
    rerender(<BookingReviewEntry bookingId={bookingId} />);
    await screen.findByRole("alert");
    await act(async () => {
      finishOld({
        bookingId,
        review: { id: "private-old", rating: 1, body: "이전 계정 비공개 내용", hidden: false },
      });
    });
    expect(screen.queryByDisplayValue("이전 계정 비공개 내용")).not.toBeInTheDocument();
  });

  it("shows reports to an ops viewer without moderation controls", async () => {
    mocks.moderation.mockResolvedValue({
      canModerate: false,
      items: [
        {
          id: "r",
          publicAlias: "상담고객 ABC",
          rating: 1,
          body: "후기",
          createdAt: "2026-10-01T00:00:00Z",
          reply: null,
          repliedAt: null,
          hidden: false,
          hiddenReason: null,
          reports: [{ reason: "privacy", detail: "확인 요청", createdAt: "2026-10-01T00:00:00Z" }],
          audit: [],
        },
      ],
    });
    render(<ReviewModerationPanel />);
    expect(await screen.findByText("운영 열람자는 조회만 가능합니다.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "사유를 기록하고 숨김" })).not.toBeInTheDocument();
    expect(mocks.moderate).not.toHaveBeenCalled();
  });
});
