import { fireEvent, render, screen, waitFor, act, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  VIDEO_MEDIA_PATH,
  VIDEO_DURATION_MS,
  type VideoItem,
  type VideoProgress,
  type VideoManaged,
} from "@/lib/videos";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  authError: null as string | null,
  retryConnection: vi.fn(),
  admin: false,
  accessLoading: false,
  list: vi.fn(),
  get: vi.fn(),
  progress: vi.fn(),
  save: vi.fn(),
  history: vi.fn(),
  remove: vi.fn(),
  adminList: vi.fn(),
  edit: vi.fn(),
  publish: vi.fn(),
  choiceOptions: vi.fn(),
  choiceLink: vi.fn(),
  choiceContext: vi.fn(),
  catalog: vi.fn(),
  entryState: {} as { videoHistoryEntryId?: string },
  hydrated: true,
  link: vi.fn(),
}));
vi.mock("@/lib/play.functions", () => ({ playCatalogFn: mocks.catalog }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  useHydrated: () => mocks.hydrated,
  useLocation: ({
    select,
  }: {
    select: (location: { state: typeof mocks.entryState }) => unknown;
  }) => select({ state: mocks.entryState }),
  Link: (props: { to: string; params?: { videoId: string }; children: React.ReactNode }) => {
    mocks.link(props);
    const href = props.params ? props.to.replace("$videoId", props.params.videoId) : props.to;
    return <a href={href}>{props.children}</a>;
  },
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
    loading: mocks.accessLoading,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/videos.functions", () => ({
  videoListFn: mocks.list,
  videoGetFn: mocks.get,
  videoProgressGetFn: mocks.progress,
  videoProgressSaveFn: mocks.save,
  videoHistoryFn: mocks.history,
  videoDeleteFn: mocks.remove,
  videoAdminListFn: mocks.adminList,
  videoSaveFn: mocks.edit,
  videoPublishFn: mocks.publish,
  videoChoiceOptionsFn: mocks.choiceOptions,
  videoChoiceLinkSaveFn: mocks.choiceLink,
  videoChoiceContextFn: mocks.choiceContext,
  videoAuditFn: () => Promise.resolve({ items: [] }),
}));
import {
  VideoAdminPage,
  VideoDetailPage,
  VideoHistoryPage,
  VideoListPage,
  VideoPlayer,
} from "./videos-view";
import { choiceContent } from "@/lib/play-content";
const publicChoice = {
  key: "forest-story",
  title: "숲의 이야기",
  introduction: "나의 선택",
  category: "story",
  engine: "choice",
  sortOrder: 1,
  availability: "ready",
};
const video: VideoItem = {
  id: "video-a",
  title: "무음 합성 영상",
  introduction: "움직이는 도형",
  mediaPath: VIDEO_MEDIA_PATH,
  durationMs: VIDEO_DURATION_MS,
  isTest: true,
  publishedRevision: 1,
};
const progress: VideoProgress = {
  videoId: video.id,
  positionMs: 2500,
  contentRevision: 1,
  revision: 2,
  deleted: false,
  updatedAt: null,
};
beforeEach(() => {
  mocks.authError = null;
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.admin = false;
  mocks.accessLoading = false;
  mocks.entryState = {};
  mocks.hydrated = true;
  mocks.list.mockResolvedValue({ items: [video] });
  mocks.get.mockResolvedValue(video);
  mocks.progress.mockResolvedValue(progress);
  mocks.history.mockResolvedValue({ items: [] });
  mocks.remove.mockResolvedValue({ deleted: true });
  mocks.adminList.mockResolvedValue({ items: [] });
  mocks.choiceOptions.mockResolvedValue({ items: [] });
  mocks.catalog.mockResolvedValue({ items: [publicChoice] });
  mocks.save.mockImplementation(
    async ({ data }: { data: { positionMs: number; revision: number } }) => ({
      ...progress,
      positionMs: data.positionMs,
      revision: data.revision + 1,
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
describe("video choice entry and administration", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const linkedVideo: VideoItem = {
    ...video,
    id,
    choiceContentKey: "forest-story",
    choiceContentVersion: 1,
    choiceAvailable: true,
    publicationRevision: 8,
  };
  const option = {
    key: "forest-story",
    title: "숲의 이야기",
    introduction: "나의 선택",
    contentVersion: 1,
    content: choiceContent["forest-story"],
  };
  const managed: VideoManaged = {
    ...linkedVideo,
    choiceContentKey: null,
    choiceContentVersion: null,
    publishedChoiceContentKey: null,
    publishedChoiceContentVersion: null,
    assetKey: "daon-synthetic-video-v1",
    rightsConfirmed: true,
    revision: 3,
    published: true,
    publicationRevision: 8,
  };
  it("offers guest login without requiring playback or reading private progress", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    render(<VideoDetailPage videoId={id} />);
    const link = await screen.findByRole("link", { name: "선택 시작" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe(`/play/forest-story?videoId=${id}`);
    expect(mocks.progress).not.toHaveBeenCalled();
    expect(mocks.choiceContext).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    const introduction = screen.getByRole("region", { name: "영상의 선택 이야기" });
    expect(introduction).toHaveTextContent(publicChoice.title);
    expect(introduction).toHaveTextContent(publicChoice.introduction);
    expect(introduction).toHaveTextContent(choiceContent["forest-story"].description);
    expect(introduction).toHaveTextContent("3단계의 선택");
    expect(introduction).toHaveTextContent(
      "로그인 후 선택을 시작하고 결과를 내 기록에 저장할 수 있어요.",
    );
    expect(mocks.catalog).toHaveBeenCalledTimes(1);
  });
  it("keeps the public video introduction and retries identity before opening personal history or a linked choice", async () => {
    mocks.authError = "계정 연결 실패";
    mocks.get.mockResolvedValue(linkedVideo);
    const view = render(<VideoDetailPage videoId={id} />);
    await screen.findByRole("heading", { name: linkedVideo.title });
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(mocks.retryConnection).toHaveBeenCalledOnce();
    expect(mocks.progress).not.toHaveBeenCalled();
    expect(mocks.choiceContext).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "선택 시작" })).toBeNull();
    expect(screen.queryByRole("link", { name: "로그인" })).toBeNull();
    view.rerender(<VideoHistoryPage />);
    expect(screen.getByRole("button", { name: "로그인 연결 다시 확인" })).toBeVisible();
    expect(mocks.history).not.toHaveBeenCalled();
    mocks.authError = null;
    mocks.user = null;
    view.rerender(<VideoDetailPage videoId={id} />);
    expect(await screen.findByRole("link", { name: "선택 시작" })).toHaveAttribute(
      "href",
      expect.stringContaining(encodeURIComponent(id)),
    );
  });
  it("separates choice resume from video playback progress", async () => {
    mocks.get.mockResolvedValue(linkedVideo);
    mocks.choiceContext.mockResolvedValue({
      actorId: "owner-a",
      available: true,
      latestRecord: { id: "22222222-2222-4222-8222-222222222222" },
    });
    render(<VideoDetailPage videoId={id} />);
    expect(await screen.findByRole("link", { name: "선택 이어하기" })).toHaveAttribute(
      "href",
      `/play/forest-story?videoId=${id}&recordId=22222222-2222-4222-8222-222222222222`,
    );
    expect(screen.getByRole("link", { name: "선택 시작" })).toHaveAttribute(
      "href",
      `/play/forest-story?videoId=${id}`,
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("loads one public catalog for the list and identifies only a currently available connection", async () => {
    const unavailable = {
      ...linkedVideo,
      id: "22222222-2222-4222-8222-222222222222",
      choiceAvailable: false,
    };
    mocks.list.mockResolvedValue({ items: [linkedVideo, unavailable] });
    render(<VideoListPage />);
    expect(
      await screen.findByText(`연결된 선택 이야기: ${publicChoice.title}`),
    ).toBeInTheDocument();
    expect(screen.getByText("지금은 연결된 선택 이야기를 이용할 수 없어요.")).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "소개 보기" }).map((link) => link.getAttribute("href")),
    ).toEqual([`/videos/${id}`, `/videos/${unavailable.id}`]);
    expect(mocks.catalog).toHaveBeenCalledTimes(1);
    expect(mocks.choiceContext).not.toHaveBeenCalled();
    expect(mocks.progress).not.toHaveBeenCalled();
  });
  it("keeps video playback independent while public metadata loads, fails and retries", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    let reject!: (error: Error) => void;
    mocks.catalog.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const { container } = render(<VideoDetailPage videoId={id} />);
    await waitFor(() => expect(mocks.catalog).toHaveBeenCalledTimes(1));
    const media = container.querySelector("video");
    expect(media).toHaveAttribute("src", VIDEO_MEDIA_PATH);
    expect(screen.getByRole("button", { name: "선택 시작" })).toBeDisabled();
    await act(async () => reject(new Error("private catalog error")));
    const region = screen.getByRole("region", { name: "영상의 선택 이야기" });
    expect(within(region).getByRole("alert")).toHaveTextContent("정보를 불러오지 못했습니다.");
    expect(screen.queryByText("private catalog error")).not.toBeInTheDocument();
    expect(container.querySelector("video")).toBe(media);
    expect(screen.queryByRole("link", { name: "선택 시작" })).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByRole("link", { name: "선택 시작" })).toBeInTheDocument();
    expect(container.querySelector("video")).toBe(media);
    expect(mocks.catalog).toHaveBeenCalledTimes(2);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.progress).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each([
    { label: "missing public entry", version: 1, items: [] },
    { label: "unknown immutable version", version: 99, items: [publicChoice] },
    {
      label: "unavailable catalog entry",
      version: 1,
      items: [{ ...publicChoice, availability: "paused" }],
    },
    { label: "ambiguous catalog entry", version: 1, items: [publicChoice, publicChoice] },
  ])("does not offer choice entry for $label but retains the video", async ({ version, items }) => {
    mocks.user = null;
    mocks.get.mockResolvedValue({ ...linkedVideo, choiceContentVersion: version });
    mocks.catalog.mockResolvedValue({ items });
    const { container } = render(<VideoDetailPage videoId={id} />);
    await screen.findByText("지금은 연결된 선택 이야기를 이용할 수 없어요.");
    expect(screen.getByRole("button", { name: "선택 시작" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "선택 시작" })).not.toBeInTheDocument();
    expect(container.querySelector("video")).toHaveAttribute("src", VIDEO_MEDIA_PATH);
    expect(mocks.choiceOptions).not.toHaveBeenCalled();
    expect(mocks.choiceContext).not.toHaveBeenCalled();
  });
  it("renders full bounded long public titles and introductions without substituting another topic", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue({
      ...linkedVideo,
      title: "긴 영상 제목 ".repeat(8),
      introduction: "긴 영상 소개 ".repeat(80),
    });
    const longChoice = {
      ...publicChoice,
      title: "긴 선택 제목 ".repeat(4).trim(),
      introduction: "소개 문장 ".repeat(25).trim(),
    };
    mocks.catalog.mockResolvedValue({ items: [longChoice] });
    render(<VideoDetailPage videoId={id} />);
    const heading = await screen.findByRole("heading", { name: longChoice.title });
    expect(heading.parentElement).toHaveClass("break-words");
    expect(screen.getByText(longChoice.introduction)).toHaveClass("whitespace-pre-wrap");
    expect(screen.getByText(choiceContent["forest-story"].description)).toBeInTheDocument();
    expect(screen.queryByText("두 사람의 연애 성향과 속마음")).not.toBeInTheDocument();
  });
  it("rechecks publication before copying only the canonical public introduction URL", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    render(<VideoDetailPage videoId={id} />);
    fireEvent.click(await screen.findByRole("button", { name: "소개 링크 복사" }));
    await screen.findByText("링크를 복사했어요.");
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(copy).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/videos/${id}`);
    const copied = new URL(copy.mock.calls[0][0]);
    expect(copied.search).toBe("");
    expect(copied.hash).toBe("");
    expect(mocks.progress).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each([
    { publicationRevision: 9 },
    { publishedRevision: 2 },
    { choiceContentKey: "relationship" },
    { choiceContentVersion: 2 },
    { choiceAvailable: false },
    { introduction: "바뀐 소개" },
  ])("does not copy when the current public introduction changed: %j", async (change) => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    const copy = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    render(<VideoDetailPage videoId={id} />);
    const button = await screen.findByRole("button", { name: "소개 링크 복사" });
    mocks.get.mockResolvedValue({ ...linkedVideo, ...change });
    fireEvent.click(button);
    await screen.findByText("내용이 바뀌었어요. 최신 내용을 확인한 뒤 다시 선택해 주세요.");
    expect(copy).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "영상 소개 링크" })).not.toBeInTheDocument();
  });
  it("keeps failed share checks private and offers clean fallback after an explicit retry", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    vi.stubGlobal("navigator", {});
    render(<VideoDetailPage videoId={id} />);
    const button = await screen.findByRole("button", { name: "소개 링크 복사" });
    mocks.get.mockRejectedValueOnce(new Error("private read diagnostic"));
    fireEvent.click(button);
    await screen.findByText("지금은 공유할 수 없어요.");
    expect(screen.queryByText("private read diagnostic")).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByRole("textbox", { name: "영상 소개 링크" })).toHaveValue(
      `${window.location.origin}/videos/${id}`,
    );
    expect(mocks.get).toHaveBeenCalledTimes(3);
  });
  it("does not share a removed video or complete an old account's delayed share check", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    const copy = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    const view = render(<VideoDetailPage videoId={id} />);
    const button = await screen.findByRole("button", { name: "소개 링크 복사" });
    mocks.get.mockRejectedValueOnce(new Error("지금 볼 수 없는 영상이에요."));
    fireEvent.click(button);
    await screen.findByText("지금은 공유할 수 없어요.");
    expect(copy).not.toHaveBeenCalled();
    let resolve!: (value: VideoItem) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    fireEvent.click(button);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(3));
    mocks.user = { id: "owner-b" };
    mocks.choiceContext.mockResolvedValue({
      actorId: "owner-b",
      available: true,
      latestRecord: null,
    });
    view.rerender(<VideoDetailPage videoId={id} />);
    await screen.findByRole("link", { name: "선택 시작" });
    await act(async () => resolve(linkedVideo));
    expect(copy).not.toHaveBeenCalled();
    expect(screen.queryByText("링크를 복사했어요.")).not.toBeInTheDocument();
  });
  it("lets a guest reload a changed introduction and then share the current public page", async () => {
    mocks.user = null;
    mocks.get.mockResolvedValue(linkedVideo);
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    render(<VideoDetailPage videoId={id} />);
    const button = await screen.findByRole("button", { name: "소개 링크 복사" });
    const current = {
      ...linkedVideo,
      title: "변경된 공개 제목",
      publicationRevision: 9,
      publishedRevision: 2,
    };
    mocks.get.mockResolvedValue(current);
    fireEvent.click(button);
    await screen.findByText("내용이 바뀌었어요. 최신 내용을 확인한 뒤 다시 선택해 주세요.");
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "소개 다시 불러오기" }));
    await screen.findByRole("heading", { name: current.title });
    fireEvent.click(screen.getByRole("button", { name: "소개 링크 복사" }));
    await screen.findByText("링크를 복사했어요.");
    expect(copy).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/videos/${id}`);
    expect(mocks.progress).not.toHaveBeenCalled();
  });
  it("preserves the same administrator's draft while permission revalidation masks and disables it", async () => {
    mocks.admin = true;
    const view = render(<VideoAdminPage />);
    const title = await screen.findByRole("textbox", { name: "제목" });
    const introduction = screen.getByRole("textbox", { name: "소개" });
    const reason = screen.getByRole("textbox", { name: "변경 사유" });
    fireEvent.change(title, { target: { value: "보존할 제목" } });
    fireEvent.change(introduction, { target: { value: "보존할 소개" } });
    fireEvent.change(reason, { target: { value: "권한 재검증 입력 보존" } });
    mocks.accessLoading = true;
    mocks.admin = false;
    view.rerender(<VideoAdminPage />);
    expect(screen.getByRole("status")).toHaveTextContent("권한 확인 중이에요.");
    expect(screen.queryByRole("textbox", { name: "제목" })).not.toBeInTheDocument();
    expect(title).toBeInTheDocument();
    expect(title).not.toBeVisible();
    expect(title).toBeDisabled();
    expect(title.closest("[inert]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "초안 저장" })).not.toBeInTheDocument();
    expect(mocks.edit).not.toHaveBeenCalled();
    mocks.accessLoading = false;
    mocks.admin = true;
    view.rerender(<VideoAdminPage />);
    expect(screen.getByRole("textbox", { name: "제목" })).toBe(title);
    expect(title).toHaveValue("보존할 제목");
    expect(introduction).toHaveValue("보존할 소개");
    expect(reason).toHaveValue("권한 재검증 입력 보존");
    expect(title).toBeEnabled();
    expect(mocks.adminList).toHaveBeenCalledTimes(1);
  });
  it.each(["denied", "different-account", "signed-out"] as const)(
    "discards and masks the previous administrator draft after %s",
    async (transition) => {
      mocks.admin = true;
      const view = render(<VideoAdminPage />);
      const title = await screen.findByRole("textbox", { name: "제목" });
      fireEvent.change(title, { target: { value: "이전 관리자 비공개 초안" } });
      mocks.accessLoading = transition !== "denied";
      mocks.admin = false;
      if (transition === "different-account") mocks.user = { id: "owner-b" };
      if (transition === "signed-out") mocks.user = null;
      view.rerender(<VideoAdminPage />);
      expect(title).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue("이전 관리자 비공개 초안")).not.toBeInTheDocument();
      mocks.accessLoading = false;
      mocks.admin = true;
      mocks.user = { id: transition === "different-account" ? "owner-b" : "owner-a" };
      view.rerender(<VideoAdminPage />);
      expect(await screen.findByRole("textbox", { name: "제목" })).toHaveValue("");
      expect(mocks.edit).not.toHaveBeenCalled();
    },
  );
  it("keeps the selected choice and reason across a same-account permission recheck", async () => {
    mocks.admin = true;
    mocks.adminList.mockResolvedValue({ items: [managed] });
    mocks.choiceOptions.mockResolvedValue({ items: [option] });
    const view = render(<VideoAdminPage />);
    fireEvent.click(await screen.findByRole("button", { name: "무음 합성 영상 · 게시 중" }));
    const choices = await screen.findByRole("combobox", { name: "연결할 선택 이야기" });
    fireEvent.change(choices, { target: { value: "forest-story" } });
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "재검증 중 연결 초안 보존" },
    });
    mocks.accessLoading = true;
    mocks.admin = false;
    view.rerender(<VideoAdminPage />);
    expect(choices).not.toBeVisible();
    expect(choices).toBeDisabled();
    expect(mocks.choiceLink).not.toHaveBeenCalled();
    mocks.accessLoading = false;
    mocks.admin = true;
    view.rerender(<VideoAdminPage />);
    expect(screen.getByRole("combobox", { name: "연결할 선택 이야기" })).toBe(choices);
    expect(choices).toHaveValue("forest-story");
    expect(screen.getByRole("textbox", { name: "변경 사유" })).toHaveValue(
      "재검증 중 연결 초안 보존",
    );
    expect(screen.getByRole("button", { name: "연결 초안 저장" })).toBeEnabled();
    expect(mocks.adminList).toHaveBeenCalledTimes(1);
  });
  it("saves and previews a separate choice draft before publication", async () => {
    mocks.admin = true;
    mocks.adminList.mockResolvedValue({ items: [managed] });
    mocks.choiceOptions.mockResolvedValue({ items: [option] });
    render(<VideoAdminPage />);
    fireEvent.click(await screen.findByRole("button", { name: "무음 합성 영상 · 게시 중" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "연결할 선택 이야기" }), {
      target: { value: "forest-story" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "선택 연결 초안 검사" },
    });
    expect(screen.getByText("현재 게시 연결: 없음")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "초안 미리보기" })).toHaveTextContent(
      choiceContent["forest-story"].steps[0].question,
    );
    expect(screen.getByRole("region", { name: "초안 미리보기" })).toHaveTextContent(
      option.introduction,
    );
    expect(screen.getByRole("region", { name: "초안 미리보기" })).toHaveTextContent("3단계의 선택");
    expect(screen.getByRole("region", { name: "초안 미리보기" })).toHaveTextContent(
      "로그인 후 선택을 시작하고 결과를 내 기록에 저장할 수 있어요.",
    );
    expect(screen.getByRole("button", { name: "저장본 게시" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "제목" })).toBeDisabled();
    const saved = {
      ...managed,
      choiceContentKey: "forest-story",
      choiceContentVersion: 1,
      revision: 4,
    };
    mocks.choiceLink.mockImplementationOnce(async () => {
      mocks.adminList.mockResolvedValue({ items: [saved] });
      return saved;
    });
    fireEvent.click(screen.getByRole("button", { name: "연결 초안 저장" }));
    await waitFor(() =>
      expect(mocks.choiceLink).toHaveBeenCalledWith({
        data: expect.objectContaining({
          videoId: id,
          choiceContentKey: "forest-story",
          revision: 3,
          reason: "선택 연결 초안 검사",
          requestId: expect.any(String),
        }),
      }),
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "제목" })).toBeEnabled());
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "검토한 선택 초안 게시" },
    });
    mocks.publish.mockResolvedValue({
      ...saved,
      publishedChoiceContentKey: "forest-story",
      publishedChoiceContentVersion: 1,
      publicationRevision: 9,
    });
    fireEvent.click(screen.getByRole("button", { name: "저장본 게시" }));
    await waitFor(() =>
      expect(mocks.publish).toHaveBeenCalledWith({
        data: expect.objectContaining({ id, revision: 4, publicationRevision: 8, publish: true }),
      }),
    );
  });
  it("keeps admin selection on conflict and adopts latest only after confirmation", async () => {
    mocks.admin = true;
    mocks.adminList.mockResolvedValue({ items: [managed] });
    mocks.choiceOptions.mockResolvedValue({ items: [option] });
    mocks.choiceLink.mockRejectedValue(
      new Error("다른 창에서 변경했어요. 최신 내용을 확인해 주세요."),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<VideoAdminPage />);
    fireEvent.click(await screen.findByRole("button", { name: "무음 합성 영상 · 게시 중" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "연결할 선택 이야기" }), {
      target: { value: "forest-story" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "연결 충돌 입력 보존" },
    });
    fireEvent.click(screen.getByRole("button", { name: "연결 초안 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("combobox", { name: "연결할 선택 이야기" })).toHaveValue(
      "forest-story",
    );
    const latest = { ...managed, title: "다른 창의 제목", revision: 4 };
    mocks.adminList.mockResolvedValue({ items: [latest] });
    fireEvent.click(screen.getByRole("button", { name: "최신 저장본 확인" }));
    fireEvent.click(await screen.findByRole("button", { name: "최신 저장본으로 바꾸기" }));
    expect(screen.getByRole("combobox", { name: "연결할 선택 이야기" })).toHaveValue(
      "forest-story",
    );
    expect(screen.getByRole("textbox", { name: "변경 사유" })).toHaveValue("연결 충돌 입력 보존");
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "최신 저장본으로 바꾸기" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "제목" })).toHaveValue("다른 창의 제목"),
    );
    expect(screen.getByRole("combobox", { name: "연결할 선택 이야기" })).toHaveValue("");
  });
  it("ignores an old account's delayed choice entry", async () => {
    mocks.get.mockResolvedValue(linkedVideo);
    let resolve!: (value: unknown) => void;
    mocks.choiceContext.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = render(<VideoDetailPage videoId={id} />);
    await waitFor(() => expect(mocks.choiceContext).toHaveBeenCalledTimes(1));
    mocks.user = { id: "owner-b" };
    mocks.choiceContext.mockResolvedValue({
      actorId: "owner-b",
      available: true,
      latestRecord: null,
    });
    view.rerender(<VideoDetailPage videoId={id} />);
    await act(async () =>
      resolve({
        actorId: "owner-a",
        available: true,
        latestRecord: { id: "22222222-2222-4222-8222-222222222222" },
      }),
    );
    await screen.findByRole("link", { name: "선택 시작" });
    expect(screen.queryByRole("link", { name: "선택 이어하기" })).not.toBeInTheDocument();
  });
});
describe("video views and owner records", () => {
  it.each([
    [undefined, "/videos"],
    ["another-video", "/videos"],
    [video.id, "/videos/history"],
  ] as const)(
    "returns the introduction to its own entry screen for marker %s",
    async (marker, target) => {
      mocks.entryState = { videoHistoryEntryId: marker };
      render(<VideoDetailPage videoId={video.id} />);
      await screen.findByText(video.title);
      expect(screen.getByRole("link", { name: "뒤로" })).toHaveAttribute("href", target);
      expect(mocks.save).not.toHaveBeenCalled();
    },
  );
  it("updates the server-rendered back link when the browser restores the history entry", () => {
    mocks.entryState = { videoHistoryEntryId: video.id };
    mocks.hydrated = false;
    const view = render(<VideoDetailPage videoId={video.id} />);
    const back = screen.getByRole("link", { name: "뒤로" });
    expect(back).toHaveAttribute("href", "/videos");
    mocks.hydrated = true;
    view.rerender(<VideoDetailPage videoId={video.id} />);
    expect(back).toHaveAttribute("href", "/videos/history");
  });
  it("keeps the history origin off the URL for both ways of opening a saved video", async () => {
    mocks.history.mockResolvedValue({ items: [{ ...progress, video }] });
    render(<VideoHistoryPage />);
    for (const name of [video.title, "이어보기"]) {
      const link = await screen.findByRole("link", { name });
      expect(link).toHaveAttribute("href", `/videos/${video.id}`);
      expect(mocks.link).toHaveBeenCalledWith(
        expect.objectContaining({
          children: name,
          params: { videoId: video.id },
          state: { videoHistoryEntryId: video.id },
        }),
      );
    }
  });
  it("locks draft fields during delayed saves and publications, retaining input on failure", async () => {
    mocks.admin = true;
    const user = userEvent.setup();
    let finish!: (value: VideoManaged) => void;
    mocks.edit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<VideoAdminPage />);
    const title = await screen.findByRole("textbox", { name: "제목" });
    fireEvent.change(title, { target: { value: "요청에 담긴 제목" } });
    fireEvent.change(screen.getByRole("textbox", { name: "소개" }), {
      target: { value: "시험 소개" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "합성 초안 저장 검사" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "영상의 사용 권리를 확인했어요." }));
    fireEvent.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledTimes(1));
    for (const field of screen.getAllByRole("textbox")) expect(field).toBeDisabled();
    const rights = screen.getByRole("checkbox", { name: "영상의 사용 권리를 확인했어요." });
    expect(rights).toBeDisabled();
    await user.type(title, "응답 전에 추가하려는 제목");
    await user.click(rights);
    expect(title).toHaveValue("요청에 담긴 제목");
    expect(rights).toBeChecked();
    const saved: VideoManaged = {
      ...video,
      title: "요청에 담긴 제목",
      introduction: "시험 소개",
      assetKey: "daon-synthetic-video-v1",
      rightsConfirmed: true,
      revision: 1,
      published: false,
      publicationRevision: 0,
    };
    mocks.adminList.mockResolvedValue({ items: [saved] });
    await act(async () => finish(saved));
    expect(await screen.findByRole("textbox", { name: "제목" })).toHaveValue("요청에 담긴 제목");
    for (const field of screen.getAllByRole("textbox")) expect(field).not.toBeDisabled();
    let fail!: (error: Error) => void;
    mocks.publish.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "합성 게시 지연 검사" },
    });
    fireEvent.click(screen.getByRole("button", { name: "저장본 게시" }));
    await waitFor(() => expect(mocks.publish).toHaveBeenCalledTimes(1));
    for (const field of screen.getAllByRole("textbox")) expect(field).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "영상의 사용 권리를 확인했어요." })).toBeDisabled();
    await act(async () => fail(new Error("게시를 저장하지 못했어요.")));
    await screen.findByText("게시를 저장하지 못했어요.");
    for (const field of screen.getAllByRole("textbox")) expect(field).not.toBeDisabled();
    expect(screen.getByRole("textbox", { name: "변경 사유" })).toHaveValue("합성 게시 지연 검사");
    expect(screen.getByRole("textbox", { name: "제목" })).toHaveValue("요청에 담긴 제목");
  });
  it("shows an unavailable public video without a player, private progress or a futile retry", async () => {
    mocks.get.mockRejectedValue(new Error("지금 볼 수 없는 영상이에요."));
    const { container } = render(<VideoDetailPage videoId={video.id} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("지금 볼 수 없는 영상이에요.");
    expect(container.querySelector("video")).toBeNull();
    expect(screen.queryByRole("button", { name: "다시 불러오기" })).not.toBeInTheDocument();
    expect(mocks.progress).not.toHaveBeenCalled();
  });
  it("keeps unknown read failures private and retryable", async () => {
    mocks.get.mockRejectedValue(new Error("private database diagnostic"));
    render(<VideoDetailPage videoId={video.id} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("정보를 불러오지 못했습니다.");
    expect(screen.getByRole("button", { name: "다시 불러오기" })).toBeInTheDocument();
    expect(screen.queryByText("private database diagnostic")).not.toBeInTheDocument();
  });
  it("opens a real detail target and labels synthetic footage without pretending live consultation", async () => {
    render(<VideoListPage />);
    expect(await screen.findByRole("link", { name: "소개 보기" })).toHaveAttribute(
      "href",
      "/videos/video-a",
    );
    expect(screen.getByText("합성 시험 영상")).toBeInTheDocument();
  });
  it("restores the server resume position after media metadata arrives", () => {
    const { container } = render(
      <VideoPlayer video={video} initialProgress={progress} ownerId="owner-a" reload={vi.fn()} />,
    );
    const media = container.querySelector("video")!;
    Object.defineProperty(media, "duration", { configurable: true, value: 11.817 });
    fireEvent.loadedMetadata(media);
    expect(media.currentTime).toBe(2.5);
    expect(media).toHaveAttribute("src", VIDEO_MEDIA_PATH);
    expect(media).not.toHaveAttribute("autoplay");
  });
  it("preserves failed position input and reuses the request when the same save is retried", async () => {
    mocks.save.mockRejectedValueOnce(new Error("저장하지 못했어요."));
    const { container } = render(
      <VideoPlayer video={video} initialProgress={progress} ownerId="owner-a" reload={vi.fn()} />,
    );
    const media = container.querySelector("video")!;
    media.currentTime = 4.125;
    fireEvent.timeUpdate(media);
    fireEvent.click(screen.getByRole("button", { name: "위치 저장" }));
    await screen.findByRole("alert");
    expect(media.currentTime).toBe(4.125);
    expect(screen.getByTestId("video-saved-position")).toHaveTextContent("0:02");
    fireEvent.click(screen.getByRole("button", { name: "위치 저장" }));
    await waitFor(() =>
      expect(screen.getByTestId("video-saved-position")).toHaveTextContent("0:04"),
    );
    expect(mocks.save.mock.calls[0][0].data.requestId).toBe(
      mocks.save.mock.calls[1][0].data.requestId,
    );
    expect(mocks.save.mock.calls[1][0].data.positionMs).toBe(4125);
  });
  it("retries the same local media without navigating or overwriting the last playback position", () => {
    render(
      <VideoPlayer video={video} initialProgress={progress} ownerId="owner-a" reload={vi.fn()} />,
    );
    const media = screen.getByLabelText(video.title) as HTMLVideoElement;
    const load = vi.spyOn(media, "load").mockImplementation(() => {});
    fireEvent.loadedMetadata(media);
    media.currentTime = 3;
    fireEvent.timeUpdate(media);
    fireEvent.error(media);
    fireEvent.click(screen.getByRole("button", { name: "영상 다시 불러오기" }));
    expect(load).toHaveBeenCalledOnce();
    media.currentTime = 0;
    fireEvent.timeUpdate(media);
    fireEvent.pause(media);
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.loadedMetadata(media);
    expect(media.currentTime).toBe(3);
    expect(screen.queryByRole("button", { name: "영상 다시 불러오기" })).toBeNull();
    expect(media).not.toHaveAttribute("autoplay");
  });
  it("blocks duplicate saves and only rewinds after a confirmed restart save", async () => {
    let finish!: (v: unknown) => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { container } = render(
      <VideoPlayer video={video} initialProgress={progress} ownerId="owner-a" reload={vi.fn()} />,
    );
    const media = container.querySelector("video")!;
    media.currentTime = 2.5;
    fireEvent.click(screen.getByRole("button", { name: "처음부터" }));
    fireEvent.click(screen.getByRole("button", { name: "처음부터" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(media.currentTime).toBe(2.5);
    await act(async () => finish({ ...progress, positionMs: 0, revision: 3 }));
    expect(media.currentTime).toBe(0);
    expect(screen.getByTestId("video-saved-position")).toHaveTextContent("0:00");
  });
  it("masks prior owner progress immediately on account switch and ignores its late response", async () => {
    let finish!: (v: VideoProgress) => void;
    mocks.progress.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<VideoDetailPage videoId={video.id} />);
    await waitFor(() => expect(mocks.progress).toHaveBeenCalledTimes(1));
    mocks.user = null;
    rerender(<VideoDetailPage videoId={video.id} />);
    await screen.findByRole("link", { name: "로그인" });
    await act(async () => finish(progress));
    expect(screen.queryByTestId("video-saved-position")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "위치 저장" })).not.toBeInTheDocument();
  });
  it("refuses an unexpected media URL before a player is rendered", () => {
    const { container } = render(
      <VideoPlayer
        video={{ ...video, mediaPath: "https://evil.invalid/video.webm" }}
        initialProgress={progress}
        ownerId="owner-a"
        reload={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("재생할 수 없어요");
    expect(container.querySelector("video")).toBeNull();
  });
  it("lets the owner delete an unavailable video's record without revealing its title or URL", async () => {
    mocks.history.mockResolvedValue({ items: [{ ...progress, video: null }] });
    render(<VideoHistoryPage />);
    await screen.findByText("지금 볼 수 없는 영상이에요.");
    expect(screen.queryByRole("link", { name: "이어보기" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "기록 삭제" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    expect(mocks.remove.mock.calls[0][0].data).toEqual(
      expect.objectContaining({ videoId: video.id, revision: 2 }),
    );
  });
  it("does not load administration or private history for unauthorized/anonymous sessions", async () => {
    const { unmount } = render(<VideoAdminPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만");
    expect(mocks.adminList).not.toHaveBeenCalled();
    unmount();
    mocks.user = null;
    render(<VideoHistoryPage />);
    expect(screen.getByRole("link", { name: "로그인" })).toBeInTheDocument();
    expect(mocks.history).not.toHaveBeenCalled();
  });
  it("keeps an unsaved admin draft when switching videos is cancelled", async () => {
    mocks.admin = true;
    mocks.adminList.mockResolvedValue({
      items: [
        {
          ...video,
          assetKey: "daon-synthetic-video-v1",
          rightsConfirmed: true,
          revision: 1,
          published: false,
          publicationRevision: 0,
        },
      ],
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<VideoAdminPage />);
    const title = await screen.findByRole("textbox", { name: "제목" });
    fireEvent.change(title, { target: { value: "아직 저장하지 않은 제목" } });
    fireEvent.click(screen.getByRole("button", { name: "무음 합성 영상 · 비공개" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(title).toHaveValue("아직 저장하지 않은 제목");
    confirm.mockRestore();
  });
});
