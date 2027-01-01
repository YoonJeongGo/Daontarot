import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import { intentSearch, type IntentDetail, type IntentPost } from "@/lib/intents";
import { intentCommentNotices } from "@/lib/intent-comment-feedback";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  authError: null as string | null,
  retryConnection: vi.fn(),
  admin: false,
  context: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  comment: vi.fn(),
  react: vi.fn(),
  report: vi.fn(),
  reports: vi.fn(),
  moderate: vi.fn(),
  profile: vi.fn(),
  location: { pathname: "/wishes", searchStr: "" },
  blocker: vi.fn(),
  router: {
    history: { location: { pathname: "/predictions", search: "" } },
    parseLocation: (location: { pathname: string }) => location,
    options: { parseSearch: (value: string) => Object.fromEntries(new URLSearchParams(value)) },
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/catalog.functions", () => ({
  getCounselorProfileFn: mocks.profile,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useBlocker: mocks.blocker,
  useRouter: () => mocks.router,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: typeof mocks.location }) => unknown;
  }) => select({ location: mocks.location }),
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string;
    params?: { tarotistId: string };
    search?: Record<string, string>;
    children: ReactNode;
  }) => (
    <a
      {...props}
      href={
        params
          ? `/counselors/${params.tarotistId}`
          : to + (search ? "?" + new URLSearchParams(search) : "")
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
    retryConnection: mocks.retryConnection,
  }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    isAdmin: mocks.admin,
    userId: mocks.user?.id,
    loading: false,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
// Opinion ledger controls have their own UI/server/SQL and native-flow coverage.
vi.mock("./prediction-opinions", () => ({
  PredictionOpinions: () => null,
  PredictionOpinionModeration: () => null,
}));
vi.mock("@/lib/intents.functions", () => ({
  intentContextFn: mocks.context,
  intentListFn: mocks.list,
  intentPublicListFn: mocks.list,
  intentGetFn: mocks.get,
  intentPublicGetFn: mocks.get,
  intentSaveFn: mocks.save,
  intentPublishFn: mocks.publish,
  intentCommentFn: mocks.comment,
  intentReactFn: mocks.react,
  intentReportFn: mocks.report,
  intentReportsFn: mocks.reports,
  intentModerateFn: mocks.moderate,
}));
import { IntentPage } from "./intent-community";
import { IntentModerationPage } from "./intent-moderation";
const post: IntentPost = {
  id: "10000000-0000-4000-8000-000000000001",
  kind: "wish",
  title: "합성 소원 초안",
  body: "직접 작성한 소원의 내용",
  topic: "life",
  visibility: "private",
  targetDate: null,
  revision: 1,
  hidden: false,
  createdAt: "2026-10-28T00:00:00Z",
  publishedAt: null,
  firstPublishedAt: null,
  canEdit: true,
  contentLocked: false,
  alias: "회원 abcdef",
  counselorId: null,
  commentCount: 0,
  reactionCount: 0,
  liked: false,
};
const detail: IntentDetail = {
  post,
  comments: [],
  versions: [],
  total: 0,
  page: 1,
  size: 20,
  canInteract: false,
};
const search = intentSearch({ postId: post.id }, "wish");
beforeEach(() => {
  mocks.authError = null;
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.admin = false;
  mocks.location = { pathname: "/wishes", searchStr: "" };
  mocks.router.history.location = { pathname: "/predictions", search: "" };
  mocks.profile.mockResolvedValue(null);
  mocks.context.mockResolvedValue({ canWrite: true, enabled: true });
  mocks.get.mockResolvedValue(detail);
  mocks.list.mockResolvedValue({ items: [post], total: 1, page: 1, size: 10 });
  mocks.save.mockResolvedValue({ id: post.id, revision: 2 });
  mocks.publish.mockResolvedValue({
    id: post.id,
    revision: 2,
    action: "publish",
  });
  mocks.comment.mockResolvedValue({
    id: "10000000-0000-4000-8000-000000000002",
    revision: 1,
  });
  mocks.reports.mockResolvedValue({ items: [], total: 0, page: 1, size: 10 });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
describe("prediction and wish user journeys", () => {
  it("keeps the requested personal wishes screen on identity retry without briefly showing another account's posts", async () => {
    mocks.authError = "계정 연결 실패";
    mocks.location = { pathname: "/wishes", searchStr: "?scope=mine" };
    const search = intentSearch({ scope: "mine" }, "wish");
    const view = render(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(mocks.retryConnection).toHaveBeenCalledOnce();
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    mocks.authError = null;
    mocks.user = null;
    view.rerender(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    const login = await screen.findByRole("link", { name: "로그인" });
    expect(
      new URL(login.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe("/wishes?scope=mine");
  });
  it.each([
    ["prediction", "detail"],
    ["wish", "detail"],
    ["prediction", "write"],
    ["wish", "write"],
    ["prediction", "list"],
    ["wish", "list"],
  ] as const)("returns a guest to the same %s %s and filters after login", async (kind, mode) => {
    mocks.user = null;
    const current = intentSearch(
      {
        postId: mode === "detail" ? post.id : undefined,
        write: mode === "write",
        query: "관계 & 새 출발",
        scope: "participated",
        topic: "love",
        period: "past",
        sort: "popular",
        page: 2,
        listPage: mode === "list" ? undefined : 3,
      },
      kind,
    );
    const params = new URLSearchParams(
      Object.entries(current)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, String(value)]),
    );
    const pathname = kind === "prediction" ? "/predictions" : "/wishes";
    mocks.location = { pathname, searchStr: "?" + params };
    mocks.get.mockResolvedValue({
      ...detail,
      post: { ...post, kind },
      page: 2,
    });
    render(<IntentPage kind={kind} search={current} onChange={vi.fn()} />);
    const link = await screen.findByRole("link", {
      name: "로그인",
    });
    const destination = new URL(
      link.getAttribute("href")!,
      "https://local.invalid",
    ).searchParams.get("redirectTo");
    expect(destination).toBe(pathname + "?" + params);
    expect(mocks.context).not.toHaveBeenCalled();
    for (const write of [mocks.save, mocks.publish, mocks.comment, mocks.react, mocks.report])
      expect(write).not.toHaveBeenCalled();
  });
  it.each([
    { pathname: "/login", searchStr: "?redirectTo=https://example.invalid" },
    { pathname: "/wishes", searchStr: "?query=%0auntrusted" },
  ])("keeps an unsafe or unrelated router destination on the wish list", async (location) => {
    mocks.user = null;
    mocks.location = location;
    render(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    const link = await screen.findByRole("link", {
      name: "로그인",
    });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe("/wishes");
  });
  it("copies the selected prediction card's public link without opening it or copying list filters", async () => {
    const first = {
      ...post,
      kind: "prediction" as const,
      title: "첫 전망",
      visibility: "public" as const,
      publishedAt: post.createdAt,
    };
    const second = { ...first, id: "10000000-0000-4000-8000-000000000002", title: "두 번째 전망" };
    const draft = {
      ...first,
      id: "10000000-0000-4000-8000-000000000003",
      title: "내 초안",
      publishedAt: null,
    };
    mocks.list.mockResolvedValue({ items: [first, second, draft], total: 3, page: 1, size: 10 });
    mocks.get.mockResolvedValue({ ...detail, post: second });
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "navigator",
      Object.create(window.navigator, { clipboard: { value: { writeText: copy } } }),
    );
    try {
      const onChange = vi.fn();
      render(
        <IntentPage
          kind="prediction"
          search={intentSearch({ scope: "mine", query: "전망" }, "prediction")}
          onChange={onChange}
        />,
      );
      const cards = await screen.findAllByRole("article");
      expect(within(cards[2]).queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();
      expect(mocks.get).not.toHaveBeenCalled();
      fireEvent.click(within(cards[1]).getByRole("button", { name: "링크 복사" }));
      await within(cards[1]).findByText("링크를 복사했어요.");
      expect(mocks.get).toHaveBeenCalledWith({ data: { id: second.id, page: 1 } });
      expect(copy).toHaveBeenCalledOnce();
      expect(copy).toHaveBeenCalledWith(
        window.location.origin + "/predictions?postId=" + second.id,
      );
      expect(within(cards[0]).queryByText("링크를 복사했어요.")).not.toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("discards a pending card share when another account opens its own list", async () => {
    const listed = {
      ...post,
      kind: "prediction" as const,
      visibility: "public" as const,
      publishedAt: post.createdAt,
    };
    mocks.list.mockResolvedValue({ items: [listed], total: 1, page: 1, size: 10 });
    let confirmPublic!: (result: IntentDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise<IntentDetail>((resolve) => {
          confirmPublic = resolve;
        }),
    );
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "navigator",
      Object.create(window.navigator, { clipboard: { value: { writeText: copy } } }),
    );
    try {
      const renderList = () => (
        <IntentPage
          kind="prediction"
          search={intentSearch({ scope: "mine" }, "prediction")}
          onChange={vi.fn()}
        />
      );
      const view = render(renderList());
      fireEvent.click(await screen.findByRole("button", { name: "링크 복사" }));
      expect(mocks.get).toHaveBeenCalledWith({ data: { id: listed.id, page: 1 } });
      mocks.user = { id: "owner-b" };
      mocks.list.mockResolvedValue({ items: [], total: 0, page: 1, size: 10 });
      view.rerender(renderList());
      await screen.findByText("조건에 맞는 글이 없어요.");
      await act(async () => confirmPublic({ ...detail, post: listed }));
      expect(copy).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens the chosen prediction card's comments and focuses them after the detail arrives", async () => {
    const first = {
      ...post,
      kind: "prediction" as const,
      visibility: "public" as const,
      publishedAt: post.createdAt,
      commentCount: 1,
    };
    const second = { ...first, id: "10000000-0000-4000-8000-000000000002", commentCount: 3 };
    mocks.user = null;
    mocks.list.mockResolvedValue({ items: [first, second], total: 12, page: 2, size: 10 });
    mocks.get.mockResolvedValue({ ...detail, post: second, total: 3 });
    const navigate = vi.fn();
    function ListAndDetail() {
      const [current, setCurrent] = useState(
        intentSearch({ page: 2, topic: "career" }, "prediction"),
      );
      return (
        <IntentPage
          kind="prediction"
          search={current}
          onChange={(next) => {
            navigate(next);
            setCurrent(next);
          }}
        />
      );
    }
    render(<ListAndDetail />);
    fireEvent.click(await screen.findByRole("button", { name: "댓글 3" }));
    expect(await screen.findByRole("heading", { name: "댓글 3" })).toHaveFocus();
    expect(mocks.get).toHaveBeenCalledWith({ data: { id: second.id, page: 1 } });
    expect(mocks.comment).not.toHaveBeenCalled();
    expect(mocks.react).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "목록으로" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, topic: "career", postId: undefined }),
    );
    expect(screen.queryByRole("button", { name: /^공감 / })).not.toBeInTheDocument();
  });

  it("sets and clears the signed-in member's reaction only on the chosen card with server counts", async () => {
    const first = {
      ...post,
      kind: "prediction" as const,
      visibility: "public" as const,
      publishedAt: post.createdAt,
      reactionCount: 2,
    };
    let second = { ...first, id: "10000000-0000-4000-8000-000000000002", reactionCount: 5 };
    mocks.list.mockImplementation(async () => ({
      items: [first, second],
      total: 2,
      page: 1,
      size: 10,
    }));
    let finish!: () => void;
    mocks.react
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => {
              second = { ...second, liked: true, reactionCount: 8 };
              resolve({ liked: true });
            };
          }),
      )
      .mockImplementationOnce(async () => {
        second = { ...second, liked: false, reactionCount: 7 };
        return { liked: false };
      });
    render(
      <IntentPage kind="prediction" search={intentSearch({}, "prediction")} onChange={vi.fn()} />,
    );
    const like = await screen.findByRole("button", { name: "공감 5" });
    fireEvent.click(like);
    fireEvent.click(like);
    await waitFor(() => expect(mocks.react).toHaveBeenCalledTimes(1));
    expect(mocks.react).toHaveBeenCalledWith({
      data: expect.objectContaining({
        expectedActorId: "owner-a",
        postId: second.id,
        targetKind: "post",
        targetId: second.id,
        liked: true,
      }),
    });
    await act(async () => finish());
    const unlike = await screen.findByRole("button", { name: "공감 8", pressed: true });
    expect(screen.getByRole("button", { name: "공감 2", pressed: false })).toBeVisible();
    fireEvent.click(unlike);
    expect(await screen.findByRole("button", { name: "공감 7", pressed: false })).toBeVisible();
    expect(mocks.react).toHaveBeenCalledTimes(2);
    expect(mocks.react).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ postId: second.id, liked: false }),
    });
  });

  it("shows the public counselor author in both prediction list and detail", async () => {
    const prediction: IntentPost = {
      ...post,
      kind: "prediction",
      counselorId: "public-author",
      visibility: "public",
      publishedAt: post.createdAt,
      targetDate: "2026-10-30",
    };
    mocks.profile.mockResolvedValue({
      id: "public-author",
      name: "공개 전망 작성자",
      photoUrl: "https://example.invalid/author.jpg",
    });
    mocks.list.mockResolvedValue({
      items: [prediction],
      total: 1,
      page: 1,
      size: 10,
    });
    mocks.get.mockResolvedValue({ ...detail, post: prediction });
    const view = render(
      <IntentPage kind="prediction" search={intentSearch({}, "prediction")} onChange={vi.fn()} />,
    );
    expect(
      await screen.findByRole("link", {
        name: "공개 전망 작성자 상담사 프로필",
      }),
    ).toHaveAttribute("href", "/counselors/public-author");
    view.rerender(
      <IntentPage
        kind="prediction"
        search={intentSearch({ postId: post.id }, "prediction")}
        onChange={vi.fn()}
      />,
    );
    const link = await screen.findByRole("link", {
      name: "공개 전망 작성자 상담사 프로필",
    });
    expect(link.querySelector("img")).toHaveAttribute("src", "https://example.invalid/author.jpg");
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it.each(["prediction", "wish"] as const)(
    "returns the %s list page after independently paging comments",
    async (kind) => {
      const listed = { ...post, kind, topic: "career" as const };
      const comments = Array.from({ length: 21 }, (_, index) => ({
        id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        parentId: null,
        body: `페이지를 구분하는 댓글 ${index + 1}`,
        revision: 1,
        createdAt: post.createdAt,
        canEdit: false,
        alias: "합성 회원",
        reactionCount: 0,
        liked: false,
      }));
      mocks.list.mockImplementation(async ({ data }) => ({
        items: [listed],
        total: 11,
        page: data.page,
        size: 10,
      }));
      mocks.get.mockImplementation(async ({ data }) => ({
        ...detail,
        post: listed,
        comments: comments.slice((data.page - 1) * 20, data.page * 20),
        total: 21,
        page: data.page,
        size: 20,
      }));
      const changes = vi.fn();
      function Journey() {
        const [current, setCurrent] = useState(
          intentSearch(
            { page: 2, query: "유지할 목록 검색", topic: "career", sort: "popular" },
            kind,
          ),
        );
        return (
          <IntentPage
            kind={kind}
            search={current}
            onChange={(next) => {
              changes(next);
              setCurrent(next);
            }}
          />
        );
      }
      render(<Journey />);
      fireEvent.click(await screen.findByRole("button", { name: listed.title }));
      await screen.findByText("페이지를 구분하는 댓글 1", { exact: true });
      expect(changes).toHaveBeenLastCalledWith(
        expect.objectContaining({ postId: listed.id, page: 1, listPage: 2 }),
      );
      fireEvent.click(
        within(screen.getByRole("navigation", { name: "페이지 이동" })).getByRole("button", {
          name: "다음",
        }),
      );
      await screen.findByText("페이지를 구분하는 댓글 21", { exact: true });
      expect(
        screen.queryByText("페이지를 구분하는 댓글 1", { exact: true }),
      ).not.toBeInTheDocument();
      expect(mocks.get).toHaveBeenLastCalledWith({ data: { id: listed.id, page: 2 } });
      fireEvent.click(screen.getByRole("button", { name: "목록으로" }));
      await screen.findByRole("button", { name: listed.title });
      expect(changes).toHaveBeenLastCalledWith(
        expect.objectContaining({
          page: 2,
          listPage: undefined,
          postId: undefined,
          query: "유지할 목록 검색",
          topic: "career",
          sort: "popular",
        }),
      );
      expect(mocks.list).toHaveBeenLastCalledWith({
        data: expect.objectContaining({
          page: 2,
          query: "유지할 목록 검색",
          topic: "career",
          sort: "popular",
        }),
      });
      expect(mocks.list.mock.calls.at(-1)![0].data).not.toHaveProperty("listPage");
      fireEvent.change(screen.getByLabelText("주제"), { target: { value: "love" } });
      await waitFor(() =>
        expect(mocks.list).toHaveBeenLastCalledWith({
          data: expect.objectContaining({ page: 1, topic: "love", query: "유지할 목록 검색" }),
        }),
      );
      expect(changes).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, listPage: undefined }),
      );
      for (const write of [mocks.save, mocks.publish, mocks.comment, mocks.react, mocks.report])
        expect(write).not.toHaveBeenCalled();
    },
  );
  it("retains a rejected draft and retries the same request without duplicating it", async () => {
    const change = vi.fn();
    const view = render(
      <IntentPage kind="wish" search={{ ...search, write: true }} onChange={change} />,
    );
    await screen.findByLabelText("제목");
    fireEvent.change(screen.getByLabelText("내용"), {
      target: { value: "실패해도 보관할 내 초안" },
    });
    mocks.save.mockRejectedValueOnce(new Error("저장하지 못했어요."));
    fireEvent.click(screen.getByRole("button", { name: "초안 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("내용")).toHaveValue("실패해도 보관할 내 초안");
    fireEvent.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ ...search, write: false, page: 1 }));
    expect(mocks.save.mock.calls[0][0].data.requestId).toBe(
      mocks.save.mock.calls[1][0].data.requestId,
    );
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("keeps unsaved draft text on focus and blocks stale overwrite until explicitly loading the new version", async () => {
    render(<IntentPage kind="wish" search={{ ...search, write: true }} onChange={vi.fn()} />);
    await screen.findByLabelText("제목");
    fireEvent.change(screen.getByLabelText("내용"), {
      target: { value: "내 미저장 수정" },
    });
    mocks.get.mockResolvedValue({
      ...detail,
      post: { ...post, body: "다른 탭에 저장된 수정", revision: 2 },
    });
    fireEvent(window, new Event("focus"));
    await screen.findByText("다른 변경이 있어요. 입력 내용은 유지했어요.");
    expect(screen.getByLabelText("내용")).toHaveValue("내 미저장 수정");
    expect(screen.getByRole("button", { name: "초안 저장" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    expect(screen.getByLabelText("내용")).toHaveValue("다른 탭에 저장된 수정");
    fireEvent.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][0].data.revision).toBe(2);
  });
  it("hides another author's editor even when the reader can write their own content", async () => {
    mocks.get.mockResolvedValue({
      ...detail,
      post: { ...post, canEdit: false },
    });
    render(<IntentPage kind="wish" search={{ ...search, write: true }} onChange={vi.fn()} />);
    await screen.findByText("내 글만 수정할 수 있어요.");
    expect(screen.queryByLabelText("내용")).not.toBeInTheDocument();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("discards a late private response on account change without showing the previous account text", async () => {
    let finish!: (value: IntentDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise<IntentDetail>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    mocks.user = { id: "owner-b" };
    mocks.get.mockRejectedValue(new Error("이 글에 접근할 수 없어요."));
    view.rerender(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    await screen.findByRole("alert");
    await act(async () => finish(detail));
    expect(screen.queryByText(post.body)).not.toBeInTheDocument();
  });
  it("uses an explicit publication action and preserves frozen content history", async () => {
    const view = render(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "나만 보기로 저장" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/공개 범위는 바꿀 수 없어요/)).toBeInTheDocument();
    expect(mocks.publish).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "나만 보기로 저장" }));
    await waitFor(() => expect(mocks.publish).toHaveBeenCalled());
    expect(mocks.publish.mock.calls[0][0].data).toMatchObject({
      id: post.id,
      action: "publish",
      revision: 1,
    });
    mocks.get.mockResolvedValue({
      ...detail,
      post: { ...post, contentLocked: true, firstPublishedAt: post.createdAt },
      versions: [
        {
          revision: 1,
          title: post.title,
          body: post.body,
          targetDate: null,
          publishedAt: post.createdAt,
        },
      ],
    });
    fireEvent(window, new Event("focus"));
    await screen.findByText("게시 이력");
    expect(screen.queryByRole("button", { name: "초안 수정" })).not.toBeInTheDocument();
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("preserves a failed reply and uses only the selected parent with a stable retry key", async () => {
    const comment = {
      id: "10000000-0000-4000-8000-000000000002",
      parentId: null,
      body: "원래 댓글",
      revision: 1,
      createdAt: post.createdAt,
      canEdit: false,
      alias: "회원 123456",
      reactionCount: 0,
      liked: false,
    };
    mocks.get.mockResolvedValue({
      ...detail,
      canInteract: true,
      comments: [comment],
      total: 1,
    });
    render(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "답글" }));
    fireEvent.change(screen.getByLabelText("답글"), {
      target: { value: "다시 보낼 응원 답글" },
    });
    mocks.comment.mockRejectedValueOnce(new Error(intentCommentNotices.invalid));
    fireEvent.click(screen.getByRole("button", { name: "답글 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("답글")).toHaveValue("다시 보낼 응원 답글");
    fireEvent.click(screen.getByRole("button", { name: "답글 저장" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledTimes(2));
    expect(mocks.comment.mock.calls[0][0].data.parentId).toBe(comment.id);
    expect(mocks.comment.mock.calls[0][0].data.requestId).toBe(
      mocks.comment.mock.calls[1][0].data.requestId,
    );
  });
  it("does not fetch private activity as a guest or moderation as a non-admin", async () => {
    mocks.user = null;
    const view = render(
      <IntentPage
        kind="wish"
        search={intentSearch({ scope: "mine" }, "wish")}
        onChange={vi.fn()}
      />,
    );
    expect(await screen.findByRole("link", { name: "로그인" })).toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
    view.unmount();
    render(<IntentModerationPage />);
    await screen.findByText("관리자만 이용할 수 있어요.");
    expect(mocks.reports).not.toHaveBeenCalled();
  });
});

const ownA = {
  id: "20000000-0000-4000-8000-000000000001",
  parentId: null,
  body: "내 댓글 A 원문",
  revision: 1,
  createdAt: post.createdAt,
  canEdit: true,
  alias: "합성 작성자",
  reactionCount: 0,
  liked: false,
};
const ownB = { ...ownA, id: "20000000-0000-4000-8000-000000000002", body: "내 댓글 B 원문" };
function interactive(kind: "prediction" | "wish" = "prediction"): IntentDetail {
  return {
    ...detail,
    post: { ...post, kind, visibility: "public", publishedAt: post.createdAt, canEdit: false },
    canInteract: true,
    comments: [{ ...ownA }, { ...ownB }],
    total: 2,
  };
}
function commentAction(text: string, name: string) {
  const article = screen.getByText(text, { exact: true }).closest("article");
  if (!article) throw new Error("Comment article missing");
  return within(article).getByRole("button", { name });
}
function currentBlocker() {
  const guard = mocks.blocker.mock.calls.at(-1)![0] as {
    shouldBlockFn: (request: {
      next: { pathname: string; search: Record<string, string> };
    }) => boolean | Promise<boolean>;
    enableBeforeUnload: () => boolean;
  };
  return {
    ...guard,
    shouldBlockFn: (pathname = "/predictions", search: Record<string, string> = {}) =>
      guard.shouldBlockFn({ next: { pathname, search } }),
  };
}

describe("intent comment scoped drafts", () => {
  it.each(["prediction", "wish"] as const)(
    "confirms all internal %s target changes once and restores cancelled input selection",
    async (kind) => {
      mocks.get.mockResolvedValue(interactive(kind));
      render(
        <IntentPage
          kind={kind}
          search={intentSearch({ postId: post.id }, kind)}
          onChange={vi.fn()}
        />,
      );
      const original = await screen.findByRole("textbox", { name: "댓글" });
      fireEvent.change(original, { target: { value: "새 댓글 입력" } });
      original.focus();
      (original as HTMLTextAreaElement).setSelectionRange(1, 4);
      fireEvent.blur(original);
      vi.mocked(window.confirm).mockReturnValueOnce(false);
      fireEvent.click(commentAction(ownA.body, "답글"));
      expect(original).toHaveValue("새 댓글 입력");
      expect(original).toHaveFocus();
      expect((original as HTMLTextAreaElement).selectionStart).toBe(1);
      expect((original as HTMLTextAreaElement).selectionEnd).toBe(4);
      expect(window.confirm).toHaveBeenCalledTimes(1);
      fireEvent.click(commentAction(ownA.body, "답글"));
      const reply = screen.getByRole("textbox", { name: "답글" });
      expect(reply).toHaveValue("");
      fireEvent.change(reply, { target: { value: "A 답글 입력" } });
      vi.mocked(window.confirm).mockReturnValueOnce(false);
      fireEvent.click(commentAction(ownB.body, "답글"));
      expect(reply).toHaveValue("A 답글 입력");
      fireEvent.click(commentAction(ownB.body, "답글"));
      fireEvent.change(screen.getByRole("textbox", { name: "답글" }), {
        target: { value: "B 답글 입력" },
      });
      vi.mocked(window.confirm).mockReturnValueOnce(false);
      fireEvent.click(commentAction(ownA.body, "수정"));
      expect(screen.getByRole("textbox", { name: "답글" })).toHaveValue("B 답글 입력");
      fireEvent.click(commentAction(ownA.body, "수정"));
      const editing = screen.getByRole("textbox", { name: "댓글 수정" });
      expect(editing).toHaveValue(ownA.body);
      fireEvent.change(editing, { target: { value: "A 수정 입력" } });
      vi.mocked(window.confirm).mockReturnValueOnce(false);
      fireEvent.click(commentAction(ownB.body, "수정"));
      expect(editing).toHaveValue("A 수정 입력");
      fireEvent.click(commentAction(ownB.body, "수정"));
      expect(screen.getByRole("textbox", { name: "댓글 수정" })).toHaveValue(ownB.body);
      expect(window.confirm).toHaveBeenCalledTimes(8);
      expect(mocks.comment).not.toHaveBeenCalled();
    },
  );

  it("does not prompt on an untouched edit and does not reset a reselected target", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.click(commentAction(ownA.body, "수정"));
    fireEvent.click(commentAction(ownB.body, "수정"));
    expect(window.confirm).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "댓글 수정" });
    fireEvent.change(input, { target: { value: "남길 수정" } });
    fireEvent.click(commentAction(ownB.body, "수정"));
    expect(input).toHaveValue("남길 수정");
    expect(window.confirm).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(input).toHaveValue("남길 수정");
    expect(input).toHaveFocus();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    screen.getByRole("button", { name: "목록으로" }).focus();
    expect(currentBlocker().shouldBlockFn()).toBe(true);
    expect(input).toHaveFocus();
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });

  it("reveals a cancelled offscreen input without scrolling an already visible one", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    const input = await screen.findByRole("textbox", { name: "댓글" });
    const scroll = vi.fn();
    input.scrollIntoView = scroll;
    const box = vi
      .spyOn(input, "getBoundingClientRect")
      .mockReturnValue({ top: 1200, bottom: 1300, height: 100 } as DOMRect);
    fireEvent.change(input, { target: { value: "화면 밖에서도 유지할 입력" } });
    vi.mocked(window.confirm).mockReturnValue(false);
    fireEvent.click(commentAction(ownA.body, "답글"));
    expect(input).toHaveFocus();
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    box.mockReturnValue({ top: 150, bottom: 250, height: 100 } as DOMRect);
    fireEvent.click(commentAction(ownA.body, "답글"));
    expect(scroll).toHaveBeenCalledOnce();
  });

  it("holds the original edit revision until explicit latest content adoption", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.click(commentAction(ownA.body, "수정"));
    const input = screen.getByRole("textbox", { name: "댓글 수정" });
    fireEvent.change(input, { target: { value: "이전 버전의 내 입력" } });
    mocks.get.mockResolvedValue({
      ...interactive(),
      comments: [{ ...ownA, body: "다른 창 최신 본문", revision: 2 }, ownB],
    });
    fireEvent(window, new Event("focus"));
    await screen.findByText("다른 창 최신 본문", { exact: true });
    fireEvent.click(commentAction("다른 창 최신 본문", "수정"));
    expect(input).toHaveValue("이전 버전의 내 입력");
    expect(screen.getByRole("button", { name: "수정 저장" })).toBeDisabled();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    expect(input).toHaveValue("이전 버전의 내 입력");
    expect(input).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    await waitFor(() => expect(input).toHaveValue("다른 창 최신 본문"));
    fireEvent.change(input, { target: { value: "최신 확인 후 수정" } });
    fireEvent.click(screen.getByRole("button", { name: "수정 저장" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
    expect(mocks.comment.mock.calls[0][0].data).toMatchObject({
      id: ownA.id,
      body: "최신 확인 후 수정",
      revision: 2,
    });
  });

  it("locks target changes, editing, duplicate submission and route exit while save is pending", async () => {
    let finish!: (value: { id: string; revision: number }) => void;
    mocks.comment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    const input = await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.change(input, { target: { value: "전송 중인 본문" } });
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
    expect(input).toBeDisabled();
    expect(commentAction(ownA.body, "답글")).toBeDisabled();
    expect(commentAction(ownA.body, "수정")).toBeDisabled();
    expect(currentBlocker().shouldBlockFn()).toBe(true);
    expect(window.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    expect(mocks.comment).toHaveBeenCalledOnce();
    await act(async () => finish({ id: ownA.id, revision: 1 }));
    await screen.findByText("댓글을 저장했습니다.");
  });

  it("freezes an unknown outcome and replays the exact original request once explicitly", async () => {
    mocks.get.mockResolvedValue(interactive());
    mocks.comment.mockRejectedValueOnce(new Error("transport interrupted"));
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
      target: { value: "  같은 요청의 본문  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    const retry = await screen.findByRole("button", { name: "저장 결과 확인" });
    const frozen = screen.getByRole("textbox", { name: "댓글" });
    expect(frozen).toHaveAttribute("readonly");
    fireEvent.change(frozen, { target: { value: "다른 내용" } });
    expect(frozen).toHaveValue("  같은 요청의 본문  ");
    expect(commentAction(ownA.body, "답글")).toBeDisabled();
    let navigation!: boolean | Promise<boolean>;
    act(() => {
      navigation = currentBlocker().shouldBlockFn();
    });
    const dialog = screen.getByRole("alertdialog", { name: "초안을 버리고 이동할까요?" });
    const stay = within(dialog).getByRole("button", { name: "계속 머무르기" });
    expect(stay).toHaveFocus();
    fireEvent.click(stay);
    expect(await navigation).toBe(true);
    await waitFor(() => expect(frozen).toHaveFocus());
    expect(window.confirm).not.toHaveBeenCalled();
    expect(mocks.comment).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledTimes(2));
    expect(mocks.comment.mock.calls[1][0].data).toEqual(mocks.comment.mock.calls[0][0].data);
    expect(mocks.comment.mock.calls[0][0].data).toMatchObject({
      id: null,
      parentId: null,
      body: "같은 요청의 본문",
      revision: 0,
    });
    await screen.findByText("댓글을 저장했습니다.");
  });

  it.each(["new", "reply", "edit"] as const)(
    "retains an unknown %s through rejected navigation and abandons it only on the completed list return",
    async (mode) => {
      mocks.get.mockResolvedValue(interactive());
      mocks.comment.mockRejectedValueOnce(new Error("reply lost"));
      const remove = vi.spyOn(Storage.prototype, "removeItem");
      let downstreamRejects = true;
      const toList = vi.fn();
      function TestPage() {
        const [route, setRoute] = useState(
          intentSearch(
            { postId: post.id, query: "원래 조건", topic: "love", listPage: 2 },
            "prediction",
          ),
        );
        return (
          <IntentPage
            kind="prediction"
            search={route}
            onChange={(next) => {
              toList(next);
              const params = new URLSearchParams();
              for (const [key, value] of Object.entries(next))
                if (value !== undefined) params.set(key, String(value));
              const answer = currentBlocker().shouldBlockFn(
                "/predictions",
                Object.fromEntries(params),
              );
              void Promise.resolve(answer).then((blocked) => {
                if (blocked || downstreamRejects) return;
                mocks.router.history.location = {
                  pathname: "/predictions",
                  search: params.toString(),
                };
                setRoute(next);
              });
            }}
          />
        );
      }
      render(<TestPage />);
      await screen.findByRole("textbox", { name: "댓글" });
      if (mode !== "new")
        fireEvent.click(commentAction(ownA.body, mode === "edit" ? "수정" : "답글"));
      const label = mode === "edit" ? "댓글 수정" : mode === "reply" ? "답글" : "댓글";
      const input = screen.getByRole("textbox", { name: label }) as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "보존할 작성 본문" } });
      fireEvent.click(
        screen.getByRole("button", { name: mode === "edit" ? "수정 저장" : `${label} 저장` }),
      );
      const depart = await screen.findByRole("button", { name: "초안 버리고 이동" });
      const request = mocks.comment.mock.calls[0][0].data;
      expect(request).toMatchObject({
        postId: post.id,
        body: "보존할 작성 본문",
        delete: false,
        id: mode === "edit" ? ownA.id : null,
        revision: mode === "edit" ? ownA.revision : 0,
        parentId: mode === "reply" ? ownA.id : null,
        requestId: expect.any(String),
      });
      fireEvent.click(depart);
      const first = screen.getByRole("alertdialog");
      expect(currentBlocker().shouldBlockFn("/mypage")).toBe(true);
      fireEvent.click(within(first).getByRole("button", { name: "초안 버리고 이동" }));
      await waitFor(() => expect(input).toHaveFocus());
      expect(input).toHaveValue("보존할 작성 본문");
      expect(currentBlocker().enableBeforeUnload()).toBe(true);
      expect(mocks.comment).toHaveBeenCalledOnce();
      downstreamRejects = false;
      fireEvent.click(screen.getByRole("button", { name: "목록으로" }));
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "초안 버리고 이동" }),
      );
      expect(await screen.findByRole("textbox", { name: "상담사 전망 검색" })).toHaveValue(
        "원래 조건",
      );
      expect(toList).toHaveBeenLastCalledWith(
        expect.objectContaining({ topic: "love", page: 2, query: "원래 조건" }),
      );
      await waitFor(() =>
        expect(screen.getByRole("heading", { name: "상담사 전망", level: 1 })).toHaveFocus(),
      );
      expect(mocks.comment).toHaveBeenCalledOnce();
      expect(remove).not.toHaveBeenCalled();
      expect(window.confirm).not.toHaveBeenCalled();
    },
  );

  it.each(["account", "logout", "revoked"] as const)(
    "cancels an open leave decision when access changes by %s",
    async (change) => {
      mocks.get.mockResolvedValue(interactive());
      mocks.comment.mockRejectedValueOnce(new Error("response lost"));
      const renderPage = () => <IntentPage kind="prediction" search={search} onChange={() => {}} />;
      const view = render(renderPage());
      fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
        target: { value: "이전 계정의 내용" },
      });
      fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
      await screen.findByRole("button", { name: "저장 결과 확인" });
      let navigation!: boolean | Promise<boolean>;
      act(() => {
        navigation = currentBlocker().shouldBlockFn("/mypage");
      });
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      if (change === "revoked") {
        mocks.get.mockRejectedValue(new Error(intentCommentNotices.forbidden));
        fireEvent(window, new Event("focus"));
      } else {
        mocks.user = change === "logout" ? null : { id: "owner-b" };
        view.rerender(renderPage());
      }
      expect(await navigation).toBe(true);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(screen.queryByDisplayValue("이전 계정의 내용")).not.toBeInTheDocument();
      expect(mocks.comment).toHaveBeenCalledOnce();
      expect(screen.queryByText("댓글을 저장했습니다.")).not.toBeInTheDocument();
    },
  );

  it("keeps an exact-result retry locked until it finishes", async () => {
    mocks.get.mockResolvedValue(interactive());
    let finish!: (value: unknown) => void;
    mocks.comment.mockRejectedValueOnce(new Error("lost")).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
      target: { value: "같은 요청" },
    });
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    fireEvent.click(await screen.findByRole("button", { name: "저장 결과 확인" }));
    expect(currentBlocker().shouldBlockFn()).toBe(true);
    expect(screen.getByRole("button", { name: "초안 버리고 이동" })).toBeDisabled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mocks.comment.mock.calls[1][0].data).toEqual(mocks.comment.mock.calls[0][0].data);
    await act(async () => finish({ id: ownA.id, revision: 1 }));
    await screen.findByText("댓글을 저장했습니다.");
  });

  it("keeps an explicitly rejected request-key mismatch out of unknown recovery", async () => {
    mocks.get.mockResolvedValue(interactive());
    mocks.comment.mockRejectedValueOnce(new Error(intentCommentNotices["request-conflict"]));
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
      target: { value: "보존할 거부 입력" },
    });
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    await screen.findByText(intentCommentNotices["request-conflict"]);
    expect(screen.queryByRole("button", { name: "초안 버리고 이동" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "저장 결과 확인" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "댓글 저장" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "댓글" })).toHaveValue("보존할 거부 입력");
    expect(mocks.comment).toHaveBeenCalledOnce();
  });

  it("restores the textarea caret after disabling it for a confirmed failed save", async () => {
    let reject!: (cause: Error) => void;
    mocks.comment.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    const input = (await screen.findByRole("textbox", { name: "댓글" })) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "선택 영역을 유지할 본문" } });
    input.focus();
    input.setSelectionRange(2, 7, "backward");
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
    expect(input).toBeDisabled();
    input.blur();
    await act(async () => reject(new Error(intentCommentNotices.invalid)));
    expect(input).toHaveValue("선택 영역을 유지할 본문");
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(7);
    expect(input.selectionDirection).toBe("backward");
  });

  it("keeps a confirmed conflict draft and adopts body and revision together through a fresh read", async () => {
    mocks.get.mockResolvedValue(interactive());
    mocks.comment.mockRejectedValueOnce(new Error(intentCommentNotices.conflict));
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.click(commentAction(ownA.body, "수정"));
    const input = screen.getByRole("textbox", { name: "댓글 수정" });
    fireEvent.change(input, { target: { value: "충돌 전 입력" } });
    fireEvent.click(screen.getByRole("button", { name: "수정 저장" }));
    await screen.findByText(intentCommentNotices.conflict);
    expect(input).toHaveValue("충돌 전 입력");
    expect(input).not.toBeDisabled();
    mocks.get.mockResolvedValue({
      ...interactive(),
      comments: [{ ...ownA, body: "실제 최신 내용", revision: 2 }, ownB],
    });
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    await waitFor(() => expect(input).toHaveValue("실제 최신 내용"));
    fireEvent.change(input, { target: { value: "확인 후 작성" } });
    fireEvent.click(screen.getByRole("button", { name: "수정 저장" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledTimes(2));
    expect(mocks.comment.mock.calls[0][0].data.revision).toBe(1);
    expect(mocks.comment.mock.calls[1][0].data.revision).toBe(2);
    expect(mocks.comment.mock.calls[1][0].data.requestId).not.toBe(
      mocks.comment.mock.calls[0][0].data.requestId,
    );
  });

  it("preserves a same-actor draft hidden during an unconfirmed read failure and purges confirmed denial", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    const input = await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.change(input, { target: { value: "재확인할 내 입력" } });
    mocks.get.mockRejectedValueOnce(new Error("temporary connection error"));
    fireEvent(window, new Event("focus"));
    await screen.findByText("글을 불러오지 못했어요. 다시 불러와 주세요.");
    expect(input).toHaveValue("재확인할 내 입력");
    expect(input.closest("form")).not.toBeVisible();
    expect(input).toBeDisabled();
    expect(screen.getByText(ownA.body, { exact: true })).not.toBeVisible();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    expect(currentBlocker().shouldBlockFn()).toBe(true);
    expect(screen.getByRole("button", { name: "다시 불러오기" })).toHaveFocus();
    expect(window.confirm).toHaveBeenCalledOnce();
    vi.mocked(window.confirm).mockReturnValueOnce(true);
    expect(currentBlocker().shouldBlockFn()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(input).toBeVisible());
    expect(input).toHaveValue("재확인할 내 입력");
    mocks.get.mockRejectedValueOnce(new Error(intentCommentNotices.forbidden));
    fireEvent(window, new Event("focus"));
    await screen.findByText(intentCommentNotices.forbidden);
    expect(input).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByRole("textbox", { name: "댓글" })).toHaveValue("");
  });

  it("does not trap an empty comment on a read failure and hides private wish content and actions", async () => {
    mocks.get.mockResolvedValue(interactive());
    const view = render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("textbox", { name: "댓글" });
    mocks.get.mockRejectedValueOnce(new Error("read failed"));
    fireEvent(window, new Event("focus"));
    await screen.findByText("글을 불러오지 못했어요. 다시 불러와 주세요.");
    expect(currentBlocker().shouldBlockFn()).toBe(false);
    expect(window.confirm).not.toHaveBeenCalled();
    view.unmount();
    mocks.get.mockResolvedValue(detail);
    render(<IntentPage kind="wish" search={search} onChange={vi.fn()} />);
    await screen.findByText(post.body, { exact: true });
    mocks.get.mockRejectedValueOnce(new Error("private read failed"));
    fireEvent(window, new Event("focus"));
    await screen.findByText("글을 불러오지 못했어요. 다시 불러와 주세요.");
    expect(screen.getByText(post.body, { exact: true })).not.toBeVisible();
    expect(screen.getByText(post.title, { exact: true })).not.toBeVisible();
    expect(screen.queryByRole("button", { name: "나만 보기로 저장" })).not.toBeInTheDocument();
    expect(mocks.comment).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("does not treat absence from the fetched comment page as confirmed deletion or change the baseline", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.click(commentAction(ownA.body, "수정"));
    const input = screen.getByRole("textbox", { name: "댓글 수정" });
    fireEvent.change(input, { target: { value: "페이지 밖일 수 있는 내 수정" } });
    mocks.get.mockResolvedValueOnce({ ...interactive(), comments: [ownB] });
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    await screen.findByText("현재 목록에서 댓글을 찾지 못했어요. 다시 불러와 주세요.");
    expect(input).toHaveValue("페이지 밖일 수 있는 내 수정");
    expect(screen.getByRole("button", { name: "최신 내용 불러오기" })).not.toBeDisabled();
    // A separate successful lookup is the only action that replaces the baseline.
    mocks.get.mockResolvedValueOnce({
      ...interactive(),
      comments: [{ ...ownA, revision: 2, body: "찾은 최신 본문" }, ownB],
    });
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    await waitFor(() => expect(input).toHaveValue("찾은 최신 본문"));
    expect(mocks.comment).not.toHaveBeenCalled();
  });

  it.each(["edit", "reply"] as const)(
    "keeps the selected %s target and original CAS save when that row is outside the refreshed page",
    async (mode) => {
      mocks.get.mockResolvedValue(interactive());
      render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
      await screen.findByRole("textbox", { name: "댓글" });
      fireEvent.click(commentAction(ownA.body, mode === "edit" ? "수정" : "답글"));
      const input = screen.getByRole("textbox", { name: mode === "edit" ? "댓글 수정" : "답글" });
      fireEvent.change(input, { target: { value: "페이지가 바뀌어도 원래 버전으로 수정" } });
      mocks.get.mockResolvedValue({ ...interactive(), comments: [ownB], total: 21 });
      fireEvent(window, new Event("focus"));
      await waitFor(() =>
        expect(screen.queryByText(ownA.body, { exact: true })).not.toBeInTheDocument(),
      );
      expect(input).toHaveValue("페이지가 바뀌어도 원래 버전으로 수정");
      expect(input).not.toBeDisabled();
      const save = screen.getByRole("button", {
        name: mode === "edit" ? "수정 저장" : "답글 저장",
      });
      expect(save).not.toBeDisabled();
      fireEvent.click(save);
      await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
      expect(mocks.comment.mock.calls[0][0].data).toMatchObject({
        postId: post.id,
        id: mode === "edit" ? ownA.id : null,
        parentId: mode === "edit" ? null : ownA.id,
        revision: mode === "edit" ? 1 : 0,
        body: "페이지가 바뀌어도 원래 버전으로 수정",
      });
    },
  );

  it("purges the old edit when a verified current row explicitly removes edit permission", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("textbox", { name: "댓글" });
    fireEvent.click(commentAction(ownA.body, "수정"));
    fireEvent.change(screen.getByRole("textbox", { name: "댓글 수정" }), {
      target: { value: "권한을 잃으면 폐기할 입력" },
    });
    mocks.get.mockResolvedValue({
      ...interactive(),
      comments: [{ ...ownA, canEdit: false }, ownB],
    });
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(screen.queryByDisplayValue("권한을 잃으면 폐기할 입력")).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("textbox", { name: "댓글 수정" })).not.toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "댓글" })).toHaveValue("");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(mocks.comment).not.toHaveBeenCalled();
  });

  it.each(["disabled input", "body", "another control"] as const)(
    "recovers an unknown save focus from %s without stealing another control",
    async (focusAt) => {
      let reject!: (error: Error) => void;
      mocks.get.mockResolvedValue(interactive());
      mocks.comment.mockImplementationOnce(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          }),
      );
      render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
      const input = await screen.findByRole("textbox", { name: "댓글" });
      fireEvent.change(input, { target: { value: "결과 확인이 필요한 요청" } });
      input.focus();
      fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
      await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
      if (focusAt === "body") {
        document.body.tabIndex = -1;
        document.body.focus();
        document.body.removeAttribute("tabindex");
        expect(document.activeElement).toBe(document.body);
      } else if (focusAt === "another control") {
        screen.getByRole("button", { name: "목록으로" }).focus();
      }
      await act(async () => reject(new Error("response lost")));
      expect(
        screen.getByRole("button", {
          name: focusAt === "another control" ? "목록으로" : "저장 결과 확인",
        }),
      ).toHaveFocus();
      expect(mocks.comment).toHaveBeenCalledOnce();
    },
  );

  it("keeps confirmed success separate from a subsequent refresh failure", async () => {
    mocks.get.mockResolvedValue(interactive());
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
      target: { value: "저장 응답은 확인함" },
    });
    mocks.get.mockRejectedValue(new Error("read connection failed"));
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    await screen.findByText("댓글을 저장했습니다.");
    await screen.findByText("글을 불러오지 못했어요. 다시 불러와 주세요.");
    expect(screen.queryByRole("button", { name: "저장 결과 확인" })).not.toBeInTheDocument();
    expect(mocks.comment).toHaveBeenCalledOnce();
  });

  it("reveals the status and both recovery actions when the response is lost below the visible controls", async () => {
    const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrolled: Element[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: Element) {
        scrolled.push(this);
      },
    });
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.tagName === "HEADER") return { top: 0, bottom: 140, height: 140 } as DOMRect;
        if (this.querySelector(":scope > p[role=status]"))
          return {
            top: window.innerHeight + 20,
            bottom: window.innerHeight + 238,
            height: 218,
          } as DOMRect;
        return { top: 250, bottom: 300, height: 50 } as DOMRect;
      });
    try {
      mocks.get.mockResolvedValue(interactive());
      mocks.comment.mockRejectedValueOnce(new Error("response lost"));
      render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
      fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
        target: { value: "보이는 영역 확인" },
      });
      fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
      const retry = await screen.findByRole("button", { name: "저장 결과 확인" });
      const group = screen.getByText(/저장 여부를 확인하지 못했어요/).parentElement!;
      expect(retry).toHaveFocus();
      expect(scrolled).toContain(group);
      expect(group.style.scrollMarginTop).toContain("152px");
      expect(within(group).getByRole("button", { name: "초안 버리고 이동" })).toBeInTheDocument();
    } finally {
      rect.mockRestore();
      if (previousScroll)
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previousScroll);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("withdraws a leave decision while read access is rechecked and permits exit after a failed read", async () => {
    mocks.get.mockResolvedValue(interactive());
    mocks.comment.mockRejectedValueOnce(new Error("write response lost"));
    render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
      target: { value: "권한 확인 중 숨길 내용" },
    });
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    await screen.findByRole("button", { name: "저장 결과 확인" });
    let first!: boolean | Promise<boolean>;
    act(() => {
      first = currentBlocker().shouldBlockFn();
    });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    let fail!: (error: Error) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "댓글" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await first).toBe(true);
    expect(currentBlocker().shouldBlockFn()).toBe(true);
    await act(async () => fail(new Error("read failed")));
    await screen.findByText("글을 불러오지 못했어요. 다시 불러와 주세요.");
    expect(screen.queryByRole("textbox", { name: "댓글" })).not.toBeInTheDocument();
    let afterRead!: boolean | Promise<boolean>;
    act(() => {
      afterRead = currentBlocker().shouldBlockFn();
    });
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "초안 버리고 이동" }),
    );
    expect(await afterRead).toBe(false);
    expect(mocks.comment).toHaveBeenCalledOnce();
  });

  it("discards the old actor draft on logout and ignores its late save success", async () => {
    let finish!: (value: { id: string; revision: number }) => void;
    mocks.comment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.get.mockResolvedValue(interactive());
    const view = render(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "댓글" }), {
      target: { value: "이전 사용자 입력" },
    });
    fireEvent.click(screen.getByRole("button", { name: "댓글 저장" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
    mocks.user = null;
    view.rerender(<IntentPage kind="prediction" search={search} onChange={vi.fn()} />);
    await screen.findByRole("link", { name: "로그인" });
    await act(async () => finish({ id: ownA.id, revision: 1 }));
    expect(screen.queryByDisplayValue("이전 사용자 입력")).not.toBeInTheDocument();
    expect(screen.queryByText("댓글을 저장했습니다.")).not.toBeInTheDocument();
    expect(window.confirm).not.toHaveBeenCalled();
  });
});
