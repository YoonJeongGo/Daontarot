import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QuestionComments as Comments } from "@/lib/question-comments";
const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), react: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/question-comments.functions", () => ({
  getQuestionCommentsFn: mocks.get,
  getSignedQuestionCommentsFn: mocks.get,
  saveQuestionCommentFn: mocks.save,
  reactQuestionCommentFn: mocks.react,
}));
import { QuestionComments } from "./question-comments";
const empty: Comments = { items: [], total: 0, page: 1, size: 20, canWrite: true, closed: false };
const withParent: Comments = {
  ...empty,
  total: 1,
  items: [
    {
      id: "parent-a",
      parentId: null,
      parentAlias: null,
      alias: "회원 A",
      body: "일반 회원의 댓글",
      revision: 1,
      createdAt: "2026-10-28T00:00:00Z",
      isOwner: false,
      reactionCount: 0,
      liked: false,
    },
  ],
};
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  mocks.get.mockResolvedValue(empty);
});
describe("general question comments", () => {
  it("returns a guest to this question and its allowed list filters after comments finish loading", async () => {
    let finish!: (value: Comments) => void;
    mocks.get.mockImplementation(
      () =>
        new Promise<Comments>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(
      <QuestionComments
        questionId="question-a"
        ownerId={null}
        listSearch={{
          query: "합성",
          kind: "choice",
          access: "public",
          sort: "popular",
          page: 3,
          redirectTo: "https://outside.invalid",
          access_token: "unused",
        }}
      />,
    );
    expect(screen.queryByRole("link", { name: "로그인" })).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    await act(async () => finish({ ...empty, canWrite: false }));
    const login = new URL(
      (await screen.findByRole("link", { name: "로그인" })).getAttribute("href")!,
      "https://local.invalid",
    );
    const destination = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(destination.pathname).toBe("/questions/question-a");
    expect(destination.searchParams.get("query")).toBe("합성");
    expect(destination.searchParams.get("kind")).toBe("choice");
    expect(destination.searchParams.get("access")).toBe("public");
    expect(destination.searchParams.get("sort")).toBe("popular");
    expect(destination.searchParams.get("page")).toBe("3");
    expect(destination.searchParams.has("redirectTo")).toBe(false);
    expect(destination.searchParams.has("access_token")).toBe(false);
    view.rerender(<QuestionComments questionId="question-a" ownerId={null} />);
    expect(
      new URL(
        screen.getByRole("link", { name: "로그인" }).getAttribute("href")!,
        "https://local.invalid",
      ).searchParams.get("redirectTo"),
    ).toBe("/questions/question-a");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.react).not.toHaveBeenCalled();
  });

  it("retries a failed reaction with the same identity then reloads the authoritative count", async () => {
    mocks.get.mockResolvedValue(withParent);
    mocks.react.mockRejectedValueOnce(new Error("저장에 실패했어요"));
    render(<QuestionComments questionId="question-a" ownerId="owner-a" />);
    fireEvent.click(await screen.findByRole("button", { name: "공감 0" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "공감 0" })).toHaveAttribute("aria-pressed", "false");
    mocks.get.mockResolvedValue({
      ...withParent,
      items: [{ ...withParent.items[0], reactionCount: 1, liked: true }],
    });
    mocks.react.mockResolvedValue({ liked: true, reactionCount: 1 });
    fireEvent.click(screen.getByRole("button", { name: "공감 0" }));
    await screen.findByRole("button", { name: "공감 취소 1" });
    expect(mocks.react.mock.calls[0][0]).toEqual(mocks.react.mock.calls[1][0]);
  });
  it("discards a pending old-account reaction and never presents it as the next account's selection", async () => {
    mocks.get.mockResolvedValue(withParent);
    let finish!: (value: unknown) => void;
    mocks.react.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<QuestionComments questionId="question-a" ownerId="owner-a" />);
    fireEvent.click(await screen.findByRole("button", { name: "공감 0" }));
    await waitFor(() => expect(mocks.react).toHaveBeenCalledOnce());
    view.rerender(<QuestionComments questionId="question-a" ownerId="owner-b" />);
    await screen.findByRole("button", { name: "공감 0" });
    await act(async () => finish({ liked: true, reactionCount: 1 }));
    expect(screen.getByRole("button", { name: "공감 0" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("저장했습니다.")).not.toBeInTheDocument();
  });
  it("renders general discussion separately and keeps failed reply input with its retry identity", async () => {
    mocks.get.mockResolvedValue(withParent);
    mocks.save.mockRejectedValueOnce(new Error("저장에 실패했어요"));
    render(<QuestionComments questionId="question-a" ownerId="owner-a" />);
    await screen.findByRole("heading", { name: "일반 댓글 1" });
    fireEvent.click(screen.getByRole("button", { name: "답글" }));
    fireEvent.change(screen.getByTestId("question-reply-input"), {
      target: { value: "작성한 답글 유지" },
    });
    fireEvent.click(screen.getByTestId("question-reply-save"));
    await screen.findByRole("alert");
    expect(screen.getByTestId("question-reply-input")).toHaveValue("작성한 답글 유지");
    mocks.save.mockResolvedValueOnce({ commentId: "reply-a", revision: 1 });
    fireEvent.click(screen.getByTestId("question-reply-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[0][0]).toEqual(mocks.save.mock.calls[1][0]);
    expect(mocks.save.mock.calls[0][0].data).toMatchObject({
      parentId: "parent-a",
      questionId: "question-a",
      body: "작성한 답글 유지",
    });
  });
  it("offers only own deletion on closed questions and asks before hiding a parent's replies", async () => {
    mocks.get.mockResolvedValue({
      ...withParent,
      canWrite: false,
      closed: true,
      items: [{ ...withParent.items[0], isOwner: true }],
    });
    mocks.save.mockResolvedValue({ commentId: "parent-a", revision: 2 });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<QuestionComments questionId="question-a" ownerId="owner-a" />);
    await screen.findByText(/마감된 질문이에요/);
    expect(screen.queryByTestId("question-comment-input")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "답글" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "공감 0" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /^삭제$/ }));
    fireEvent.click(screen.getByRole("button", { name: "댓글 삭제" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("연결된 답글"));
    expect(mocks.save.mock.calls[0][0].data).toMatchObject({
      delete: true,
      commentId: "parent-a",
      revision: 1,
    });
    confirm.mockRestore();
  });
  it("removes denied private data on refresh and preserves only that account's draft for retry", async () => {
    render(<QuestionComments questionId="question-a" ownerId="owner-a" />);
    fireEvent.change(await screen.findByTestId("question-comment-input"), {
      target: { value: "오류 후 남길 입력" },
    });
    mocks.get.mockRejectedValueOnce(new Error("질문이 없거나 열람 권한이 없습니다."));
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(screen.queryByTestId("question-comment-input")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /다시/ }));
    expect(await screen.findByTestId("question-comment-input")).toHaveValue("오류 후 남길 입력");
  });
  it("clears previous-account data, drafts and late saves on account replacement", async () => {
    let complete!: (value: { commentId: string; revision: number }) => void;
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const view = render(<QuestionComments questionId="question-a" ownerId="owner-a" />);
    fireEvent.change(await screen.findByTestId("question-comment-input"), {
      target: { value: "이전 계정 입력" },
    });
    fireEvent.click(screen.getByTestId("question-comment-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    view.rerender(<QuestionComments questionId="question-a" ownerId="owner-b" />);
    await screen.findByTestId("question-comment-input");
    await act(async () => complete({ commentId: "a", revision: 1 }));
    expect(screen.getByTestId("question-comment-input")).toHaveValue("");
    expect(screen.queryByDisplayValue("이전 계정 입력")).not.toBeInTheDocument();
  });
});
