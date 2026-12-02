import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "@/lib/request-feedback";
import type { NewsDetail } from "@/lib/news";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  isAdmin: false,
  context: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  comment: vi.fn(),
  reply: vi.fn(),
  reports: vi.fn(),
  moderate: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ userId: mocks.user?.id, isAdmin: mocks.isAdmin, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/components/news-media", () => ({
  NewsMediaEditor: () => null,
  NewsMediaGallery: () => null,
}));
vi.mock("@/lib/community.functions", () => ({ getMyCommunityContextFn: mocks.context }));
vi.mock("@/lib/news.functions", () => ({
  listNewsFn: mocks.list,
  listOwnNewsFn: mocks.list,
  getNewsFn: mocks.get,
  getSignedNewsFn: mocks.get,
  getOwnNewsFn: mocks.get,
  saveNewsFn: mocks.save,
  saveNewsCommentFn: mocks.comment,
  saveNewsReplyFn: mocks.reply,
  publishNewsFn: vi.fn(),
  reactToNewsFn: vi.fn(),
  reportNewsFn: vi.fn(),
  listNewsReportsFn: mocks.reports,
  moderateNewsFn: mocks.moderate,
}));
import { CounselorNewsPage, NewsDetailPage, NewsModerationPage } from "./counselor-news";
const detail: NewsDetail = {
  post: {
    id: "post-a",
    counselorId: "counselor-a",
    counselorName: "합성 상담사",
    title: "공개 소식",
    body: "공개 본문",
    createdAt: "2026-10-27T00:00:00Z",
    publishedAt: "2026-10-27T00:00:00Z",
    reactionCount: 0,
    commentCount: 0,
    liked: false,
  },
  comments: [],
  page: 1,
  size: 20,
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.isAdmin = false;
  mocks.context.mockResolvedValue({ tarotistId: "counselor-a" });
  mocks.list.mockResolvedValue({ items: [], total: 0, page: 1, size: 10 });
  mocks.get.mockResolvedValue(detail);
  mocks.moderate.mockResolvedValue({ hidden: true });
});
describe("news editor refresh and moderation", () => {
  it("keeps failed reply input and reuses its request identity while blocking double submission", async () => {
    mocks.get.mockResolvedValue({
      ...detail,
      comments: [
        {
          id: "parent-a",
          body: "부모 댓글",
          alias: "회원 A",
          createdAt: "2026-10-27T00:00:00Z",
          revision: 1,
          canEdit: false,
          hidden: false,
          reactionCount: 0,
          liked: false,
        },
      ],
    });
    mocks.reply.mockRejectedValueOnce(new Error("답글 저장 실패"));
    render(<NewsDetailPage postId="post-a" />);
    fireEvent.click(await screen.findByRole("button", { name: /^답글$/ }));
    fireEvent.change(screen.getByTestId("news-reply-input"), {
      target: { value: "실패해도 남길 답글" },
    });
    fireEvent.click(screen.getByTestId("news-reply-save"));
    await screen.findByRole("alert");
    expect(screen.getByTestId("news-reply-input")).toHaveValue("실패해도 남길 답글");
    let finish!: (result: { commentId: string; revision: number }) => void;
    mocks.reply.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByTestId("news-reply-save"));
    fireEvent.click(screen.getByTestId("news-reply-save"));
    expect(mocks.reply).toHaveBeenCalledTimes(2);
    expect(mocks.reply.mock.calls[1][0]).toEqual(mocks.reply.mock.calls[0][0]);
    expect(mocks.reply.mock.calls[0][0].data).toMatchObject({
      parentId: "parent-a",
      commentId: null,
      body: "실패해도 남길 답글",
    });
    await act(async () => finish({ commentId: "reply-a", revision: 1 }));
    await waitFor(() => expect(screen.getByTestId("news-reply-input")).toHaveValue(""));
  });
  it("drops an old account's reply draft and late completion when a different member signs in", async () => {
    mocks.get.mockResolvedValue({
      ...detail,
      comments: [
        {
          id: "parent-a",
          body: "부모 댓글",
          alias: "회원 A",
          createdAt: "2026-10-27T00:00:00Z",
          revision: 1,
          canEdit: false,
          hidden: false,
          reactionCount: 0,
          liked: false,
        },
      ],
    });
    let finish!: (result: { commentId: string; revision: number }) => void;
    mocks.reply.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<NewsDetailPage postId="post-a" />);
    fireEvent.click(await screen.findByRole("button", { name: /^답글$/ }));
    fireEvent.change(screen.getByTestId("news-reply-input"), {
      target: { value: "이전 계정 답글" },
    });
    fireEvent.click(screen.getByTestId("news-reply-save"));
    await waitFor(() => expect(mocks.reply).toHaveBeenCalledOnce());
    mocks.user = { id: "owner-b" };
    view.rerender(<NewsDetailPage postId="post-a" />);
    await screen.findByRole("button", { name: /^답글$/ });
    await act(async () => finish({ commentId: "reply-a", revision: 1 }));
    expect(screen.queryByDisplayValue("이전 계정 답글")).not.toBeInTheDocument();
    expect(screen.queryByTestId("news-reply-input")).not.toBeInTheDocument();
  });
  it("shows a re-login notice for an invalid session without treating the error as a news article", async () => {
    mocks.get.mockRejectedValue(new Error(AUTHENTICATION_REQUIRED_MESSAGE));
    render(<NewsDetailPage postId="post-a" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(AUTHENTICATION_REQUIRED_MESSAGE);
    expect(screen.queryByTestId("news-post")).not.toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledOnce();
  });
  it("preserves unsaved news title/body on focus and other-feature refresh without remounting its role context", async () => {
    const view = render(<CounselorNewsPage />);
    await screen.findByTestId("news-title");
    fireEvent.change(screen.getByTestId("news-title"), { target: { value: "미저장 소식 제목" } });
    fireEvent.change(screen.getByTestId("news-body"), { target: { value: "미저장 소식 본문" } });
    let finish!: (value: { items: []; total: number; page: number; size: number }) => void;
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("news-title")).toHaveValue("미저장 소식 제목");
    expect(screen.getByTestId("news-body")).toHaveValue("미저장 소식 본문");
    await act(async () => finish({ items: [], total: 0, page: 1, size: 10 }));
    fireEvent(window, new Event("daon:community-changed"));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(3));
    expect(mocks.context).toHaveBeenCalledOnce();
    expect(screen.getByTestId("news-body")).toHaveValue("미저장 소식 본문");
    view.unmount();
  });
  it("preserves a new comment draft across focus and another member's reaction refresh", async () => {
    render(<NewsDetailPage postId="post-a" />);
    await screen.findByTestId("news-comment-input");
    fireEvent.change(screen.getByTestId("news-comment-input"), {
      target: { value: "작성 중인 댓글" },
    });
    let finish!: (value: NewsDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("news-comment-input")).toHaveValue("작성 중인 댓글");
    await act(async () => finish({ ...detail, post: { ...detail.post, reactionCount: 1 } }));
    expect(screen.getByRole("button", { name: "공감 1" })).toBeVisible();
    mocks.get.mockResolvedValue({ ...detail, post: { ...detail.post, reactionCount: 2 } });
    fireEvent(window, new Event("daon:community-changed"));
    await screen.findByRole("button", { name: "공감 2" });
    expect(screen.getByTestId("news-comment-input")).toHaveValue("작성 중인 댓글");
  });
  it("keeps comment draft after failed refresh while removing unverified public content until reloaded", async () => {
    render(<NewsDetailPage postId="post-a" />);
    await screen.findByTestId("news-comment-input");
    fireEvent.change(screen.getByTestId("news-comment-input"), {
      target: { value: "네트워크 실패 후 유지할 댓글" },
    });
    mocks.get.mockRejectedValueOnce(new Error("not found or unavailable"));
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(screen.queryByTestId("news-post")).not.toBeInTheDocument();
    expect(screen.queryByTestId("news-comment-input")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await screen.findByTestId("news-comment-input");
    expect(screen.getByTestId("news-comment-input")).toHaveValue("네트워크 실패 후 유지할 댓글");
  });
  it("preserves edited-comment input across readonly refresh and retains failed-save input/idempotency key", async () => {
    mocks.get.mockResolvedValue({
      ...detail,
      post: { ...detail.post, commentCount: 1 },
      comments: [
        {
          id: "comment-a",
          body: "이전 댓글",
          alias: "회원 합성",
          createdAt: "2026-10-27T00:00:00Z",
          revision: 1,
          canEdit: true,
          hidden: false,
          reactionCount: 0,
          liked: false,
        },
      ],
    });
    mocks.comment.mockRejectedValue(new Error("댓글 저장을 완료하지 못했습니다."));
    render(<NewsDetailPage postId="post-a" />);
    await screen.findByRole("button", { name: "내 댓글 수정·삭제" });
    fireEvent.click(screen.getByRole("button", { name: "내 댓글 수정·삭제" }));
    fireEvent.change(screen.getByLabelText("댓글 수정"), { target: { value: "수정 중인 댓글" } });
    fireEvent(window, new Event("daon:community-changed"));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("댓글 수정")).toHaveValue("수정 중인 댓글");
    const editForm = screen.getByLabelText("댓글 수정").closest("form")!;
    fireEvent.submit(editForm);
    await screen.findByRole("alert");
    expect(screen.getByLabelText("댓글 수정")).toHaveValue("수정 중인 댓글");
    fireEvent.submit(editForm);
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledTimes(2));
    expect(mocks.comment.mock.calls[0][0].data.requestId).toBe(
      mocks.comment.mock.calls[1][0].data.requestId,
    );
  });
  it("clears account-private drafts and ignores the previous account's late refresh", async () => {
    const view = render(<NewsDetailPage postId="post-a" />);
    await screen.findByTestId("news-comment-input");
    fireEvent.change(screen.getByTestId("news-comment-input"), {
      target: { value: "이전 계정만의 입력" },
    });
    let finish!: (value: NewsDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    mocks.user = { id: "owner-b" };
    view.rerender(<NewsDetailPage postId="post-a" />);
    await screen.findByTestId("news-comment-input");
    await act(async () => finish({ ...detail, post: { ...detail.post, liked: true } }));
    expect(screen.getByTestId("news-comment-input")).toHaveValue("");
    expect(screen.getByRole("button", { name: "공감 0" })).toHaveAttribute("aria-pressed", "false");
  });
  it("shows the full reported body and sends both report and target revision for moderation", async () => {
    mocks.isAdmin = true;
    mocks.reports.mockResolvedValue({
      items: [
        {
          id: "report-a",
          postId: "post-a",
          targetId: "post-a",
          targetKind: "post",
          reason: "privacy",
          detail: "신고 설명",
          status: "open",
          revision: 1,
          targetRevision: 3,
          targetText: "현재 제목\n현재 공개 본문",
          reportedText: "최초 제목\n접수 당시 공개 본문",
          hidden: false,
          deleted: false,
          resolution: null,
        },
      ],
      total: 1,
      page: 1,
      size: 20,
    });
    render(<NewsModerationPage />);
    await screen.findByTestId("news-report-current-text");
    expect(screen.getByTestId("news-report-row")).toHaveTextContent("개인정보 · 접수 · 공개");
    expect(screen.getByTestId("news-report-current-text")).toHaveTextContent("현재 공개 본문");
    expect(screen.getByTestId("news-report-original-text")).toHaveTextContent(
      "접수 당시 공개 본문",
    );
    fireEvent.change(screen.getByLabelText("처리 사유"), {
      target: { value: "본문 확인 후 숨김 처리" },
    });
    fireEvent.click(screen.getByRole("button", { name: "숨김 처리" }));
    await waitFor(() => expect(mocks.moderate).toHaveBeenCalledOnce());
    expect(mocks.moderate.mock.calls[0][0].data).toMatchObject({
      reportId: "report-a",
      revision: 1,
      targetRevision: 3,
      hidden: true,
    });
  });
});
