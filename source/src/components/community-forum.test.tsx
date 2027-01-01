import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import { forumDefaultSearch, type ForumDetail, type ForumPost } from "@/lib/forum";
import { resolveLoginRedirect } from "@/lib/login-redirect";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  authError: null as string | null,
  retryAuth: vi.fn(),
  admin: false,
  adminLoading: false,
  list: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  comment: vi.fn(),
  react: vi.fn(),
  report: vi.fn(),
  reports: vi.fn(),
  moderate: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  Link: ({
    to,
    params,
    search,
    children,
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    children: ReactNode;
  }) => (
    <a
      href={
        Object.entries(params ?? {}).reduce(
          (url, [key, value]) => url.replace(`$${key}`, value),
          to,
        ) +
        (search
          ? "?" +
            new URLSearchParams(
              Object.entries(search)
                .filter(([, value]) => value !== undefined)
                .map(([key, value]) => [key, String(value)]),
            )
          : "")
      }
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.user,
    loading: false,
    error: mocks.authError,
    retryConnection: mocks.retryAuth,
  }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    isAdmin: mocks.admin,
    userId: mocks.user?.id,
    loading: mocks.adminLoading,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/forum.functions", () => ({
  recordForumViewFn: vi.fn(async () => ({ viewCount: 1 })),
  listForumFn: mocks.list,
  listSignedForumFn: mocks.list,
  getForumFn: mocks.get,
  getSignedForumFn: mocks.get,
  getOwnForumFn: mocks.get,
  saveForumFn: mocks.save,
  publishForumFn: mocks.publish,
  saveForumCommentFn: mocks.comment,
  reactToForumFn: mocks.react,
  reportForumFn: mocks.report,
  listForumReportsFn: mocks.reports,
  moderateForumFn: mocks.moderate,
}));
import { ForumListPage } from "./community-forum";
import { ForumDetailPage } from "./forum-detail";
import { ForumEditorPage } from "./forum-editor";
import { ForumModerationPage } from "./forum-moderation";
const post: ForumPost = {
  id: "10000000-0000-4000-8000-000000000001",
  board: "general",
  topic: "general",
  specialty: "all",
  title: "합성 저장 글",
  body: "작성자의 본문 그대로 ChatGPT 사용 경험",
  alias: "회원 123456",
  createdAt: "2026-10-27T00:00:00Z",
  publishedAt: null,
  revision: 1,
  canEdit: true,
  commentCount: 0,
  reactionCount: 0,
  liked: false,
  published: false,
  hidden: false,
};
const detail: ForumDetail = { post, comments: [], total: 0, page: 1, size: 20 };
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.authError = null;
  mocks.admin = false;
  mocks.adminLoading = false;
  mocks.get.mockResolvedValue(detail);
  mocks.list.mockResolvedValue({ items: [post], total: 1, page: 1, size: 10 });
  mocks.reports.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });
  mocks.comment.mockResolvedValue({ commentId: "new-comment", revision: 1 });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
describe("forum customer actions and recovery", () => {
  it("opens the unfiltered public popularity list from a filtered personal board", () => {
    const onChange = vi.fn();
    render(
      <ForumListPage
        search={{
          ...forumDefaultSearch,
          scope: "mine",
          board: "review",
          specialty: "tarot",
          query: "고민",
          page: 2,
        }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "인기 글" }));
    expect(onChange).toHaveBeenCalledWith({ ...forumDefaultSearch, sort: "popular" });
  });
  it("clears narrowing conditions on an empty list without leaving the private activity or board", async () => {
    const onChange = vi.fn();
    mocks.list.mockResolvedValue({ items: [], page: 1, total: 0, size: 10 });
    const search = {
      ...forumDefaultSearch,
      scope: "commented" as const,
      board: "review" as const,
      sort: "week" as const,
      specialty: "saju" as const,
      topic: "love" as const,
      query: "결과없음",
      page: 4,
    };
    render(<ForumListPage search={search} onChange={onChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "검색·필터 해제" }));
    expect(onChange).toHaveBeenCalledWith({
      ...forumDefaultSearch,
      scope: "commented",
      board: "review",
      sort: "week",
    });
  });
  it("allows public navigation during an auth outage and retries private activity without classifying the reader as a guest", async () => {
    mocks.authError = "계정 연결 오류";
    const view = render(
      <ForumListPage search={{ ...forumDefaultSearch, scope: "mine" }} onChange={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(mocks.retryAuth).toHaveBeenCalledOnce();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "로그인" })).toBeNull();
    view.rerender(<ForumListPage search={forumDefaultSearch} onChange={vi.fn()} />);
    expect(await screen.findByText(post.title)).toBeVisible();
  });
  it.each(["mine", "commented"] as const)(
    "retains the selected %s activity list on login without fetching another user's rows",
    async (scope) => {
      mocks.user = null;
      const search = { ...forumDefaultSearch, scope, board: "general" as const, page: 2 };
      const view = render(<ForumListPage search={search} onChange={vi.fn()} />);
      const href = screen.getByRole("link", { name: "로그인" }).getAttribute("href")!;
      const dest = resolveLoginRedirect(
        new URL(href, "https://local.invalid").searchParams.get("redirectTo"),
      );
      const url = new URL(dest!, "https://local.invalid");
      expect(url.pathname).toBe("/community");
      expect(Object.fromEntries(url.searchParams)).toEqual({ scope, board: "general", page: "2" });
      expect(mocks.list).not.toHaveBeenCalled();
      mocks.user = { id: "owner-a" };
      view.rerender(<ForumListPage search={search} onChange={vi.fn()} />);
      await waitFor(() => expect(mocks.list).toHaveBeenCalledWith({ data: search }));
    },
  );
  it("returns a guest commenter to the same post with the original filtered list page", async () => {
    mocks.user = null;
    const search = {
      ...forumDefaultSearch,
      board: "anonymous" as const,
      topic: "career" as const,
      page: 2,
    };
    render(<ForumDetailPage postId={post.id} search={search} />);
    const login = await screen.findByRole("link", { name: "로그인" });
    const href = new URL(login.getAttribute("href")!, "https://local.invalid");
    const dest = new URL(resolveLoginRedirect(href.searchParams.get("redirectTo"))!, href);
    expect(dest.pathname).toBe(`/community/post/${post.id}`);
    expect(Object.fromEntries(dest.searchParams)).toEqual({
      board: "anonymous",
      topic: "career",
      page: "2",
    });
  });
  it("returns through login to the selected writing board and its exact list context", async () => {
    const search = {
      ...forumDefaultSearch,
      board: "anonymous" as const,
      topic: "career" as const,
      query: "공개 검색",
      sort: "month" as const,
      page: 2,
    };
    const list = render(<ForumListPage search={search} onChange={vi.fn()} />);
    await screen.findByText(post.title);
    const write = new URL(
      screen.getByRole("link", { name: "글쓰기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(write.pathname).toBe("/community/write");
    expect(write.searchParams.get("board")).toBe("anonymous");
    expect(write.searchParams.get("page")).toBe("2");
    list.unmount();
    mocks.user = null;
    const editor = render(<ForumEditorPage search={search} />);
    const login = new URL(
      screen.getByRole("link", { name: "로그인" }).getAttribute("href")!,
      "https://local.invalid",
    );
    const redirect = login.searchParams.get("redirectTo")!;
    expect(resolveLoginRedirect(redirect)).toBe(redirect);
    expect(new URL(redirect, "https://local.invalid").searchParams.get("board")).toBe("anonymous");
    expect(screen.queryByRole("textbox", { name: "제목" })).not.toBeInTheDocument();
    mocks.user = { id: "owner-a" };
    editor.rerender(<ForumEditorPage search={search} />);
    expect(screen.getByRole("combobox", { name: "게시판" })).toHaveValue("anonymous");
    expect(screen.getByRole("combobox", { name: "주제" })).toHaveValue("career");
    expect(screen.getByRole("textbox", { name: "제목" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "내용" })).toHaveValue("");
    const listReturn = new URL(
      screen.getByRole("link", { name: "목록으로" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(listReturn.pathname).toBe("/community");
    expect(Object.fromEntries(listReturn.searchParams)).toEqual(
      Object.fromEntries(Object.entries(search).map(([key, value]) => [key, String(value)])),
    );
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("saves a new draft in the selected supported board using the existing request path", async () => {
    const search = {
      ...forumDefaultSearch,
      board: "review" as const,
      topic: "money" as const,
      specialty: "tarot" as const,
      query: "공개 검색",
      page: 2,
    };
    const onSaved = vi.fn();
    mocks.save.mockResolvedValue({
      ...post,
      board: "review",
      topic: "money",
      specialty: "tarot",
      title: "내 경험",
      body: "직접 작성한 경험 본문",
    });
    render(<ForumEditorPage search={search} onSaved={onSaved} />);
    expect(screen.getByRole("combobox", { name: "게시판" })).toHaveValue("review");
    expect(screen.getByRole("combobox", { name: "상담 분야" })).toHaveValue("tarot");
    fireEvent.change(screen.getByRole("textbox", { name: "제목" }), {
      target: { value: "내 경험" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "내용" }), {
      target: { value: "직접 작성한 경험 본문" },
    });
    fireEvent.click(screen.getByRole("button", { name: "임시저장" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledExactlyOnceWith(post.id));
    const payload = mocks.save.mock.calls[0][0].data;
    expect(payload).toEqual({
      board: "review",
      topic: "money",
      specialty: "tarot",
      title: "내 경험",
      body: "직접 작성한 경험 본문",
      postId: null,
      revision: 0,
      requestId: expect.any(String),
    });
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("uses the stored post instead of a different board supplied in the URL", async () => {
    const publicSearch = {
      ...forumDefaultSearch,
      board: "anonymous" as const,
      topic: "career" as const,
      query: "공개 검색",
      page: 2,
    };
    const search = { ...publicSearch, postId: post.id };
    render(<ForumEditorPage postId={post.id} search={search} />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "제목" })).toHaveValue(post.title),
    );
    expect(screen.getByRole("combobox", { name: "게시판" })).toHaveValue("general");
    expect(screen.getByRole("combobox", { name: "게시판" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "주제" })).toHaveValue("general");
    expect(screen.getByRole("textbox", { name: "내용" })).toHaveValue(post.body);
    const listReturn = new URL(
      screen.getByRole("link", { name: "목록으로" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(listReturn.pathname).toBe("/community");
    expect(Object.fromEntries(listReturn.searchParams)).toEqual(
      Object.fromEntries(Object.entries(publicSearch).map(([key, value]) => [key, String(value)])),
    );
    expect(listReturn.searchParams.has("postId")).toBe(false);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("does not grant an ordinary member a privileged board by URL", () => {
    mocks.adminLoading = true;
    const view = render(<ForumEditorPage search={{ ...forumDefaultSearch, board: "notice" }} />);
    expect(screen.getByRole("status")).toHaveTextContent("작성 권한");
    expect(screen.queryByRole("textbox", { name: "제목" })).not.toBeInTheDocument();
    mocks.adminLoading = false;
    view.rerender(<ForumEditorPage search={{ ...forumDefaultSearch, board: "notice" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("작성할 권한이 없습니다");
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.admin = true;
    view.rerender(<ForumEditorPage search={{ ...forumDefaultSearch, board: "notice" }} />);
    expect(screen.getByRole("combobox", { name: "게시판" })).toHaveValue("notice");
  });
  it("preserves an allowed admin draft through revalidation and discards it after denial", () => {
    mocks.admin = true;
    const search = { ...forumDefaultSearch, board: "notice" as const };
    const view = render(<ForumEditorPage search={search} />);
    fireEvent.change(screen.getByRole("textbox", { name: "제목" }), {
      target: { value: "공지 초안" },
    });
    const body = screen.getByRole("textbox", { name: "내용" });
    fireEvent.change(body, { target: { value: "보존할 관리자 본문" } });
    body.focus();
    mocks.admin = false;
    mocks.adminLoading = true;
    view.rerender(<ForumEditorPage search={search} />);
    expect(screen.queryByRole("textbox", { name: "내용" })).not.toBeInTheDocument();
    expect(view.container.querySelector("textarea")).toHaveValue("보존할 관리자 본문");
    expect(view.container.querySelector("[hidden][inert]")).not.toBeNull();
    fireEvent.submit(view.container.querySelector("form")!);
    expect(mocks.save).not.toHaveBeenCalled();
    body.blur();
    mocks.admin = true;
    mocks.adminLoading = false;
    view.rerender(<ForumEditorPage search={search} />);
    expect(screen.getByRole("textbox", { name: "제목" })).toHaveValue("공지 초안");
    expect(screen.getByRole("textbox", { name: "내용" })).toHaveValue("보존할 관리자 본문");
    expect(screen.getByRole("textbox", { name: "내용" })).toHaveFocus();
    mocks.admin = false;
    view.rerender(<ForumEditorPage search={search} />);
    expect(screen.getByRole("alert")).toHaveTextContent("작성할 권한이 없습니다");
    expect(view.container.querySelector("textarea")).toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("shows the fixed unavailable-post notice instead of a misleading connection error", async () => {
    mocks.get.mockRejectedValue(
      new Error("글을 볼 수 없습니다. 삭제되었거나 공개가 중단되었을 수 있습니다."),
    );
    render(<ForumDetailPage postId={post.id} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("삭제되었거나 공개가 중단");
    expect(screen.queryByTestId("forum-post")).not.toBeInTheDocument();
  });
  it("keeps search/filter URL updates distinct and renders user content without rewriting it", async () => {
    const change = vi.fn();
    const view = render(
      <ForumListPage
        search={{ ...forumDefaultSearch, query: "상담", page: 3 }}
        onChange={change}
      />,
    );
    expect(await screen.findByText(post.title)).toBeInTheDocument();
    expect(screen.getByText(post.body)).toHaveTextContent("ChatGPT");
    fireEvent.change(screen.getByLabelText("커뮤니티 검색"), { target: { value: "진로" } });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(change).toHaveBeenLastCalledWith({ ...forumDefaultSearch, query: "진로", page: 1 });
    fireEvent.change(screen.getByLabelText("정렬"), { target: { value: "month" } });
    expect(change).toHaveBeenLastCalledWith({
      ...forumDefaultSearch,
      query: "상담",
      sort: "month",
      page: 1,
    });
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("clears the review specialty on board change and allows a saved URL's specialty to be cleared", async () => {
    const change = vi.fn();
    const search = {
      ...forumDefaultSearch,
      board: "review" as const,
      specialty: "tarot" as const,
      topic: "career" as const,
      sort: "week" as const,
      page: 2,
    };
    const view = render(<ForumListPage search={search} onChange={change} />);
    await screen.findByText(post.title);
    expect(screen.getByText("최근 7일 동안 받은 공감이 많은 순서입니다.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "자유" }));
    expect(change).toHaveBeenCalledWith({ ...search, board: "general", specialty: "all", page: 1 });
    view.rerender(
      <ForumListPage search={{ ...search, board: "general", sort: "month" }} onChange={change} />,
    );
    expect(screen.getByText("최근 30일 동안 받은 공감이 많은 순서입니다.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("상담 분야"), { target: { value: "all" } });
    expect(change).toHaveBeenLastCalledWith({
      ...search,
      board: "general",
      specialty: "all",
      sort: "month",
      page: 1,
    });
  });
  it("preserves editor inputs during focus refresh, rejected save and stale revision recovery", async () => {
    const view = render(<ForumEditorPage postId={post.id} />);
    await waitFor(() => expect(screen.getByLabelText("제목")).toHaveValue(post.title));
    fireEvent.change(screen.getByLabelText("제목"), { target: { value: "저장하지 않은 제목" } });
    fireEvent.change(screen.getByLabelText("내용"), { target: { value: "유지할 개인 초안" } });
    mocks.get.mockResolvedValue({
      ...detail,
      post: { ...post, title: "다른 탭 저장", revision: 2 },
    });
    fireEvent(window, new Event("focus"));
    await screen.findByText("다른 변경이 있습니다.");
    expect(screen.getByLabelText("제목")).toHaveValue("저장하지 않은 제목");
    mocks.save.mockRejectedValue(
      new Error("다른 변경이 먼저 저장되었습니다. 최신 내용을 불러와 확인해 주세요."),
    );
    fireEvent.click(screen.getByRole("button", { name: "임시저장" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("내용")).toHaveValue("유지할 개인 초안");
    expect(screen.getByRole("button", { name: "게시" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    expect(screen.getByLabelText("제목")).toHaveValue("다른 탭 저장");
    view.unmount();
  });
  it("masks previous account editor state and ignores a late response after account switch", async () => {
    let resolve!: (value: ForumDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise<ForumDetail>((done) => {
          resolve = done;
        }),
    );
    const view = render(<ForumEditorPage postId={post.id} />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    mocks.user = { id: "owner-b" };
    mocks.get.mockRejectedValue(new Error("접근할 수 없습니다."));
    view.rerender(<ForumEditorPage postId={post.id} />);
    await screen.findByRole("alert");
    await act(async () => resolve(detail));
    expect(screen.queryByLabelText("내용")).not.toBeInTheDocument();
    expect(screen.queryByText(post.body)).not.toBeInTheDocument();
  });
  it("preserves comment text on failure and sends a reply only to the selected parent", async () => {
    const c = {
      id: "comment-1",
      parentId: null,
      body: "합성 댓글",
      alias: "익명 1234",
      createdAt: post.createdAt,
      revision: 1,
      canEdit: false,
      liked: false,
      reactionCount: 0,
    };
    mocks.get.mockResolvedValue({ ...detail, comments: [c], total: 1 });
    render(<ForumDetailPage postId={post.id} />);
    await screen.findByTestId("forum-comment");
    fireEvent.click(
      within(screen.getByTestId("forum-comment")).getByRole("button", { name: "답글" }),
    );
    const input = screen.getByLabelText("답글");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "실패해도 유지할 답글" } });
    mocks.comment.mockRejectedValueOnce(new Error("요청을 처리하지 못했습니다."));
    fireEvent.click(screen.getByRole("button", { name: "답글 등록" }));
    await screen.findByRole("alert");
    expect(input).toHaveValue("실패해도 유지할 답글");
    fireEvent.click(screen.getByRole("button", { name: "답글 등록" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledTimes(2));
    expect(mocks.comment.mock.calls[0][0].data).toMatchObject({
      postId: post.id,
      parentId: c.id,
      body: "실패해도 유지할 답글",
    });
    expect(mocks.comment.mock.calls[0][0].data.requestId).toBe(
      mocks.comment.mock.calls[1][0].data.requestId,
    );
    await waitFor(() => expect(screen.getByLabelText("댓글")).toHaveValue(""));
  });
  it("requires sign-in for own activity and never calls the protected list as a guest", async () => {
    mocks.user = null;
    render(<ForumListPage search={{ ...forumDefaultSearch, scope: "mine" }} onChange={vi.fn()} />);
    expect(await screen.findByRole("link", { name: "로그인" })).toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("keeps moderator access separate and sends status filtering to the server", async () => {
    const view = render(<ForumModerationPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("관리자만");
    expect(mocks.reports).not.toHaveBeenCalled();
    mocks.admin = true;
    view.rerender(<ForumModerationPage />);
    await waitFor(() =>
      expect(mocks.reports).toHaveBeenCalledWith({ data: { page: 1, status: "all" } }),
    );
    fireEvent.change(screen.getByLabelText("처리 상태"), { target: { value: "resolved" } });
    await waitFor(() =>
      expect(mocks.reports).toHaveBeenLastCalledWith({ data: { page: 1, status: "resolved" } }),
    );
  });
});
