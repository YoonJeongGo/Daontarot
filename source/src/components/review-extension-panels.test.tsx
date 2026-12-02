import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewExtensionEditor } from "@/lib/review-extensions.types";
const mock = vi.hoisted(() => ({
  user: { id: "customer-a" } as { id: string } | null,
  load: vi.fn(),
  tags: vi.fn(),
  followup: vi.fn(),
  remove: vi.fn(),
  helpful: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/lib/review-extensions.functions", () => ({
  getReviewExtensionsFn: mock.load,
  saveReviewMetadataFn: mock.tags,
  saveReviewFollowupFn: mock.followup,
  deleteReviewFollowupFn: mock.remove,
  setReviewHelpfulFn: mock.helpful,
}));
import { ReviewExtensionForm, ReviewExtensionText, ReviewHelpful } from "./review-extension-panels";
const initial: ReviewExtensionEditor = {
  reviewId: "synthetic-review",
  revision: 0,
  canEdit: true,
  hidden: false,
  concernTags: [],
  styleTags: [],
  followup: null,
  helpfulCount: 0,
  helpfulByMe: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  mock.user = { id: "customer-a" };
  mock.load.mockResolvedValue(initial);
});

describe("review extension UI drafts and account boundary", () => {
  it("saves tags with revision, preserves an unsaved followup draft, and caps each tag set at three", async () => {
    mock.tags.mockResolvedValue({
      ...initial,
      revision: 1,
      concernTags: ["연애", "가족", "직장"],
      styleTags: ["차분한"],
    });
    render(<ReviewExtensionForm reviewId="synthetic-review" />);
    fireEvent.change(await screen.findByTestId("review-followup-body"), {
      target: { value: "태그 저장 중에도 남길 작성 내용" },
    });
    for (const tag of ["연애", "가족", "직장", "차분한"])
      fireEvent.click(screen.getByRole("checkbox", { name: tag }));
    expect(screen.getByRole("checkbox", { name: "금전" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "태그 저장" }));
    expect(await screen.findByText("후기 태그를 저장했습니다.")).toBeInTheDocument();
    expect(mock.tags).toHaveBeenCalledWith({
      data: {
        reviewId: "synthetic-review",
        expectedRevision: 0,
        concernTags: ["연애", "가족", "직장"],
        styleTags: ["차분한"],
      },
    });
    expect(screen.getByTestId("review-followup-body")).toHaveValue(
      "태그 저장 중에도 남길 작성 내용",
    );
  });
  it("keeps a failed followup draft and never invents a saved result", async () => {
    mock.followup.mockRejectedValueOnce(new Error("revision conflict"));
    render(<ReviewExtensionForm reviewId="synthetic-review" />);
    fireEvent.change(await screen.findByTestId("review-followup-body"), {
      target: { value: "후속 경험 입력" },
    });
    fireEvent.click(screen.getByRole("button", { name: "후속 후기 저장" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("입력은 유지했습니다");
    expect(screen.getByTestId("review-followup-body")).toHaveValue("후속 경험 입력");
    expect(screen.queryByText(/후속 후기를 저장했습니다/)).not.toBeInTheDocument();
  });
  it("requires confirmation to delete followup only and retains the original review contract", async () => {
    mock.load.mockResolvedValue({
      ...initial,
      revision: 2,
      followup: {
        body: "삭제할 후속 경험",
        createdAt: "2026-10-27T00:00:00Z",
        updatedAt: "2026-10-27T00:00:00Z",
      },
    });
    mock.remove.mockResolvedValue({ deleted: true, revision: 3 });
    render(<ReviewExtensionForm reviewId="synthetic-review" />);
    fireEvent.click(await screen.findByRole("button", { name: "후속 후기 삭제" }));
    expect(mock.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "후속 후기 삭제 확인" }));
    expect(await screen.findByText(/원래 별점과 후기는 유지됩니다/)).toBeInTheDocument();
    expect(mock.remove).toHaveBeenCalledWith({
      data: { reviewId: "synthetic-review", expectedRevision: 2 },
    });
    expect(screen.getByTestId("review-followup-body")).toHaveValue("");
  });
  it("uses explicit helpful set/unset and suppresses duplicate pending clicks", async () => {
    let resolve!: (value: unknown) => void;
    mock.helpful.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(<ReviewHelpful reviewId="synthetic-review" value={initial} />);
    const button = screen.getByRole("button", { name: "도움이 돼요 · 0" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mock.helpful).toHaveBeenCalledTimes(1);
    expect(mock.helpful).toHaveBeenCalledWith({
      data: { reviewId: "synthetic-review", helpful: true },
    });
    await act(async () => {
      resolve({ ...initial, helpfulCount: 1, helpfulByMe: true });
    });
    mock.helpful.mockResolvedValue({ ...initial, helpfulCount: 0, helpfulByMe: false });
    fireEvent.click(screen.getByRole("button", { name: "도움이 돼요 취소 · 1" }));
    await waitFor(() =>
      expect(mock.helpful).toHaveBeenLastCalledWith({
        data: { reviewId: "synthetic-review", helpful: false },
      }),
    );
  });
  it("discards a previous account's late private followup and clears its draft", async () => {
    let resolve!: (value: unknown) => void;
    mock.load.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = render(<ReviewExtensionForm reviewId="synthetic-review" />);
    await waitFor(() => expect(mock.load).toHaveBeenCalledOnce());
    mock.user = { id: "customer-b" };
    mock.load.mockRejectedValueOnce(new Error("not owner"));
    view.rerender(<ReviewExtensionForm reviewId="synthetic-review" />);
    await screen.findByRole("alert");
    await act(async () => {
      resolve({
        ...initial,
        followup: {
          body: "A비공개후속글",
          createdAt: "2026-10-27T00:00:00Z",
          updatedAt: "2026-10-27T00:00:00Z",
        },
      });
    });
    expect(screen.queryByDisplayValue("A비공개후속글")).not.toBeInTheDocument();
  });
  it("renders followup text inertly, with no extra star field", () => {
    const body = "<img src=x onerror=alert(1)>";
    const view = render(
      <ReviewExtensionText
        value={{
          ...initial,
          followup: { body, createdAt: "2026-10-27T00:00:00Z", updatedAt: "2026-10-27T00:00:00Z" },
        }}
      />,
    );
    expect(screen.getByText(body)).toBeInTheDocument();
    expect(view.container.querySelector("img")).toBeNull();
    expect(screen.getByText("후속 후기 · 별점 추가 없음")).toBeInTheDocument();
  });
});
