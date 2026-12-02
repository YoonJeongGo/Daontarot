import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import userEvent from "@testing-library/user-event";
import type { TileState } from "@/lib/play-engine";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  authError: null as string | null,
  retryConnection: vi.fn(),
  catalog: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  save: vi.fn(),
  linkedSave: vi.fn(),
  context: vi.fn(),
  remove: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  useNavigate: () => mocks.navigate,
  Link: ({
    to,
    children,
    search,
  }: {
    to: string;
    children: ReactNode;
    search?: Record<string, string>;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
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
  useAdminAccess: () => ({ isAdmin: false, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/play.functions", () => ({
  playCatalogFn: mocks.catalog,
  playGetSessionFn: mocks.get,
  playMySessionsFn: mocks.list,
  playSaveFn: mocks.save,
  videoChoiceSaveFn: mocks.linkedSave,
  playDeleteSessionFn: mocks.remove,
  playAdminCatalogFn: vi.fn(),
  playCatalogSaveFn: vi.fn(),
}));
vi.mock("@/lib/videos.functions", () => ({ videoChoiceContextFn: mocks.context }));
import { PlayDetailPage, PlayHubPage, Tiles, Tower } from "./play-view";
import { choiceContent, type PlaySession } from "@/lib/play-content";
import { newTower } from "@/lib/play-engine";
const linkedVideoId = "11111111-1111-4111-8111-111111111111";
const linkedRecordId = "22222222-2222-4222-8222-222222222222";
const linkedItem = {
  key: "forest-story",
  title: "숲의 이야기",
  introduction: "나의 선택",
  category: "story",
  engine: "choice" as const,
  sortOrder: 1,
};
const linkedContext = () => ({
  actorId: "owner-a",
  video: {
    id: linkedVideoId,
    title: "영상 소개",
    introduction: "선택 연결",
    publicationRevision: 7,
  },
  item: linkedItem,
  content: choiceContent["forest-story"],
  contentVersion: 1,
  available: true,
  unavailableReason: null,
  latestRecord: null as PlaySession | null,
});
const linkedRecord = (answers: number[] = [0]): PlaySession => ({
  id: linkedRecordId,
  contentKey: "forest-story",
  state: { answers },
  revision: 2,
  createdAt: "2026-11-02T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
  choice: {
    key: "forest-story",
    version: 1,
    content: choiceContent["forest-story"],
    completed: answers.length === 3,
    result: answers.map((a, i) => choiceContent["forest-story"].steps[i].reflections[a]),
  },
  videoOrigin: {
    videoId: linkedVideoId,
    publicationRevision: 7,
    executionId: "33333333-3333-4333-8333-333333333333",
    contentVersion: 1,
    available: true,
    title: "영상 소개",
  },
});
const tile: TileState = {
  board: [2, 2, ...Array<number>(14).fill(0)],
  score: 0,
  status: "playing",
};
const catalog = [
  {
    key: "2048",
    title: "2048",
    introduction: "숫자를 합쳐 보세요.",
    category: "game",
    engine: "2048",
    sortOrder: 1,
  },
];
beforeEach(() => {
  mocks.authError = null;
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.catalog.mockResolvedValue({ items: catalog });
  mocks.list.mockResolvedValue({ items: [] });
  mocks.get.mockResolvedValue({ id: "saved", contentKey: "2048", state: tile, revision: 1 });
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
describe("video linked choices", () => {
  it("shows only currently published community shortcuts in the playground navigation", async () => {
    mocks.catalog.mockResolvedValue({
      items: [
        { ...linkedItem, key: "questions", engine: "questions" },
        { ...linkedItem, key: "wishes", engine: "wishes" },
      ],
    });
    const view = render(<PlayHubPage />);
    const nav = within(screen.getByRole("navigation", { name: "놀이터 바로가기" }));
    expect(await nav.findByRole("link", { name: "고민 Q&A" })).toHaveAttribute(
      "href",
      "/questions",
    );
    expect(nav.getByRole("link", { name: "소원" })).toHaveAttribute("href", "/wishes");
    expect(nav.queryByRole("link", { name: "전망" })).toBeNull();
    view.unmount();
    mocks.catalog.mockResolvedValue({ items: [] });
    render(<PlayHubPage />);
    await screen.findByText(/지금 이용할 수 있는 콘텐츠가 없어요/);
    expect(
      within(screen.getByRole("navigation", { name: "놀이터 바로가기" })).queryByRole("link", {
        name: "소원",
      }),
    ).toBeNull();
  });
  it("keeps published introductions and waits for identity before reading a saved or video-linked choice", async () => {
    mocks.authError = "계정 연결 실패";
    mocks.catalog.mockResolvedValue({ items: [linkedItem] });
    const view = render(<PlayHubPage />);
    await screen.findByRole("heading", { name: linkedItem.title });
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(mocks.retryConnection).toHaveBeenCalledOnce();
    expect(mocks.list).not.toHaveBeenCalled();
    view.rerender(<PlayDetailPage contentKey="forest-story" recordId={linkedRecordId} />);
    await screen.findByText(linkedItem.introduction);
    expect(screen.getByRole("button", { name: "로그인 연결 다시 확인" })).toBeVisible();
    expect(mocks.get).not.toHaveBeenCalled();
    view.rerender(
      <PlayDetailPage
        contentKey="forest-story"
        recordId={linkedRecordId}
        videoId={linkedVideoId}
      />,
    );
    expect(screen.getByRole("button", { name: "로그인 연결 다시 확인" })).toBeVisible();
    expect(mocks.context).not.toHaveBeenCalled();
    mocks.authError = null;
    mocks.user = null;
    view.rerender(
      <PlayDetailPage
        contentKey="forest-story"
        recordId={linkedRecordId}
        videoId={linkedVideoId}
      />,
    );
    const dest = new URL(
      screen.getByRole("link", { name: "로그인" }).getAttribute("href")!,
      "https://local.invalid",
    ).searchParams.get("redirectTo");
    expect(dest).toContain(linkedRecordId);
    expect(dest).toContain(linkedVideoId);
  });
  beforeEach(() => {
    mocks.context.mockResolvedValue(linkedContext());
  });
  it("moves keyboard focus only after user choice and previous-step actions, including the result heading", async () => {
    const user = userEvent.setup();
    render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    const first = await screen.findByRole("button", {
      name: choiceContent["forest-story"].steps[0].options[0],
    });
    expect(
      screen.getByRole("heading", { name: choiceContent["forest-story"].steps[0].question }),
    ).not.toHaveFocus();
    first.focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("heading", { name: choiceContent["forest-story"].steps[1].question }),
    ).toHaveFocus();
    await user.tab();
    expect(
      screen.getByRole("button", { name: choiceContent["forest-story"].steps[1].options[0] }),
    ).toHaveFocus();
    await user.keyboard(" ");
    expect(
      screen.getByRole("heading", { name: choiceContent["forest-story"].steps[2].question }),
    ).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "내가 고른 이야기" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "이전 선택으로" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("heading", { name: choiceContent["forest-story"].steps[2].question }),
    ).toHaveFocus();
    const check = screen.getByRole("button", { name: "연결 상태 확인" });
    check.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(mocks.context).toHaveBeenCalledTimes(2));
    expect(check).toHaveFocus();
  });
  it("retains an in-progress choice when the current connection becomes unavailable", async () => {
    render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: choiceContent["forest-story"].steps[0].options[0],
      }),
    );
    mocks.context.mockResolvedValue({
      ...linkedContext(),
      available: false,
      video: null,
      item: null,
      content: null,
      contentVersion: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "연결 상태 확인" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "기록 저장" })).toBeDisabled());
    expect(screen.getByText(choiceContent["forest-story"].steps[1].question)).toBeInTheDocument();
    expect(mocks.linkedSave).not.toHaveBeenCalled();
  });
  it.each(["success", "failure"] as const)(
    "retains refresh button focus and rejects duplicate pointer/keyboard refresh while pending, then %s",
    async (outcome) => {
      const user = userEvent.setup();
      render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
      fireEvent.click(
        await screen.findByRole("button", {
          name: choiceContent["forest-story"].steps[0].options[0],
        }),
      );
      const question = screen.getByRole("heading", {
        name: choiceContent["forest-story"].steps[1].question,
      });
      let resolve!: (value: ReturnType<typeof linkedContext>) => void;
      let reject!: (error: Error) => void;
      mocks.context.mockImplementationOnce(
        () =>
          new Promise((done, fail) => {
            resolve = done;
            reject = fail;
          }),
      );
      const check = screen.getByRole("button", { name: "연결 상태 확인" });
      check.focus();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(mocks.context).toHaveBeenCalledTimes(2));
      expect(screen.getByRole("button", { name: "연결 상태 확인" })).toBe(check);
      expect(check).toHaveAttribute("aria-disabled", "true");
      expect(check).toHaveAttribute("aria-busy", "true");
      expect(check).not.toBeDisabled();
      expect(check).toHaveFocus();
      fireEvent.click(check);
      await user.keyboard("{Enter} ");
      expect(mocks.context).toHaveBeenCalledTimes(2);
      expect(question).toBeInTheDocument();
      expect(question).not.toHaveFocus();
      await act(async () => {
        if (outcome === "success") resolve(linkedContext());
        else reject(new Error("연결을 확인하지 못했어요."));
      });
      expect(check).toHaveAttribute("aria-disabled", "false");
      expect(check).toHaveAttribute("aria-busy", "false");
      expect(check).toHaveFocus();
      expect(question).toBeInTheDocument();
      expect(mocks.linkedSave).not.toHaveBeenCalled();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(mocks.context).toHaveBeenCalledTimes(3));
      expect(check).toHaveFocus();
    },
  );
  it("retains a choice across failed context refresh and prevents saving until a fresh context returns", async () => {
    render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: choiceContent["forest-story"].steps[0].options[0],
      }),
    );
    mocks.context.mockRejectedValueOnce(new Error("연결을 확인하지 못했어요."));
    fireEvent.click(screen.getByRole("button", { name: "연결 상태 확인" }));
    await screen.findByRole("alert");
    expect(screen.getByText(choiceContent["forest-story"].steps[1].question)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "기록 저장" })).toBeDisabled();
    mocks.context.mockResolvedValue(linkedContext());
    fireEvent.click(screen.getByRole("button", { name: "연결 상태 확인" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "기록 저장" })).toBeEnabled());
    expect(screen.getByText(choiceContent["forest-story"].steps[1].question)).toBeInTheDocument();
  });
  it("stops a changed publication without replacing the current choice", async () => {
    render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: choiceContent["forest-story"].steps[0].options[0],
      }),
    );
    mocks.context.mockResolvedValue({
      ...linkedContext(),
      video: { ...linkedContext().video, publicationRevision: 8 },
    });
    fireEvent.click(screen.getByRole("button", { name: "연결 상태 확인" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "기록 저장" })).toBeDisabled());
    expect(screen.getByText(choiceContent["forest-story"].steps[1].question)).toBeInTheDocument();
    expect(mocks.linkedSave).not.toHaveBeenCalled();
  });
  it("keeps the existing anonymous direct choice game available without a video context", async () => {
    mocks.user = null;
    mocks.catalog.mockResolvedValue({ items: [linkedItem] });
    render(<PlayDetailPage contentKey="forest-story" />);
    for (let index = 0; index < 3; index++)
      fireEvent.click(
        await screen.findByRole("button", {
          name: choiceContent["forest-story"].steps[index].options[0],
        }),
      );
    expect(screen.getByRole("heading", { name: "내가 고른 이야기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "기록 저장" })).toBeDisabled();
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.linkedSave).not.toHaveBeenCalled();
  });
  it("waits for authentication with a safe video and record return, without reading or saving private choices", () => {
    mocks.user = null;
    render(
      <PlayDetailPage
        contentKey="forest-story"
        videoId={linkedVideoId}
        recordId={linkedRecordId}
      />,
    );
    const link = screen.getByRole("link", { name: "로그인" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe(`/play/forest-story?videoId=${linkedVideoId}&recordId=${linkedRecordId}`);
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.linkedSave).not.toHaveBeenCalled();
  });
  it("does not downgrade an invalid linked address into the guest game", () => {
    render(<PlayDetailPage contentKey="forest-story" invalidVideo />);
    expect(screen.getByRole("alert")).toHaveTextContent("영상 연결 주소");
    expect(mocks.catalog).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });
  it("finishes the existing choice engine and saves the linked publication, result and resumable route", async () => {
    mocks.linkedSave.mockImplementation(async ({ data }) => ({
      ...linkedRecord(data.state.answers),
      videoOrigin: { ...linkedRecord().videoOrigin, executionId: data.executionId },
    }));
    render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    for (let index = 0; index < 3; index++)
      fireEvent.click(
        await screen.findByRole("button", {
          name: choiceContent["forest-story"].steps[index].options[0],
        }),
      );
    expect(screen.getByRole("heading", { name: "내가 고른 이야기" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await waitFor(() => expect(mocks.linkedSave).toHaveBeenCalledTimes(1));
    expect(mocks.linkedSave.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        id: null,
        key: "forest-story",
        state: { answers: [0, 0, 0] },
        revision: 0,
        videoId: linkedVideoId,
        videoPublicationRevision: 7,
        contentVersion: 1,
        executionId: expect.any(String),
        requestId: expect.any(String),
      }),
    );
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          search: { recordId: linkedRecordId, videoId: linkedVideoId },
          replace: true,
        }),
      ),
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("retries a lost response with the same request and execution, while explicit new start uses a new execution", async () => {
    mocks.linkedSave.mockRejectedValue(new Error("저장 응답을 확인하지 못했어요."));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: choiceContent["forest-story"].steps[0].options[0],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await waitFor(() => expect(mocks.linkedSave).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "새로 시작" })).toBeEnabled());
    expect(mocks.linkedSave.mock.calls[0][0].data).toEqual(mocks.linkedSave.mock.calls[1][0].data);
    fireEvent.click(screen.getByRole("button", { name: "새로 시작" }));
    fireEvent.click(
      screen.getByRole("button", { name: choiceContent["forest-story"].steps[0].options[0] }),
    );
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await waitFor(() => expect(mocks.linkedSave).toHaveBeenCalledTimes(3));
    const first = mocks.linkedSave.mock.calls[0][0].data,
      next = mocks.linkedSave.mock.calls[2][0].data;
    expect(next.executionId).not.toBe(first.executionId);
    expect(next.requestId).not.toBe(first.requestId);
  });
  it("keeps local choices on conflict and only adopts a latest record after explicit confirmation", async () => {
    mocks.context.mockResolvedValue({ ...linkedContext(), latestRecord: linkedRecord() });
    mocks.linkedSave.mockRejectedValue(new Error("기록이 변경됐어요. 최신 내용을 확인해 주세요."));
    mocks.get.mockResolvedValue({ ...linkedRecord([2, 2, 2]), revision: 3 });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <PlayDetailPage
        contentKey="forest-story"
        videoId={linkedVideoId}
        recordId={linkedRecordId}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: choiceContent["forest-story"].steps[1].options[1],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByText(choiceContent["forest-story"].steps[2].question)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "최신 기록 확인" }));
    fireEvent.click(await screen.findByRole("button", { name: "최신 기록으로 바꾸기" }));
    expect(screen.getByText(choiceContent["forest-story"].steps[2].question)).toBeInTheDocument();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "최신 기록으로 바꾸기" }));
    expect(screen.getByRole("heading", { name: "내가 고른 이야기" })).toBeInTheDocument();
    expect(
      screen.getByText(choiceContent["forest-story"].steps[0].reflections[2]),
    ).toBeInTheDocument();
    expect(mocks.linkedSave).toHaveBeenCalledTimes(1);
  });
  it("reads frozen results and deletes the owned record when its video or content is unavailable", async () => {
    const record = linkedRecord([0, 1, 2]);
    mocks.context.mockResolvedValue({
      ...linkedContext(),
      video: null,
      item: null,
      available: false,
      latestRecord: { ...record, videoOrigin: { ...record.videoOrigin, available: false } },
    });
    mocks.remove.mockResolvedValue({ deleted: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(
      <PlayDetailPage
        contentKey="forest-story"
        videoId={linkedVideoId}
        recordId={linkedRecordId}
      />,
    );
    expect(await screen.findByRole("heading", { name: "내가 고른 이야기" })).toBeInTheDocument();
    expect(
      screen.getByText(choiceContent["forest-story"].steps[1].reflections[1]),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "기록 저장" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "새로 시작" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "기록 삭제" }));
    await waitFor(() =>
      expect(mocks.remove).toHaveBeenCalledWith({
        data: expect.objectContaining({ id: linkedRecordId, revision: 2 }),
      }),
    );
    expect(mocks.linkedSave).not.toHaveBeenCalled();
  });
  it("ignores a delayed old owner context and a delayed old owner save after an account switch", async () => {
    let resolveRead!: (value: unknown) => void;
    mocks.context.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const view = render(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    await waitFor(() => expect(mocks.context).toHaveBeenCalledTimes(1));
    mocks.user = { id: "owner-b" };
    mocks.context.mockResolvedValue({
      ...linkedContext(),
      actorId: "owner-b",
      video: null,
      item: null,
      content: null,
      contentVersion: null,
      available: false,
    });
    view.rerender(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    await act(async () =>
      resolveRead({
        ...linkedContext(),
        video: { ...linkedContext().video, title: "이전 계정만의 제목" },
      }),
    );
    expect(screen.queryByText("이전 계정만의 제목")).not.toBeInTheDocument();
    mocks.user = { id: "owner-a" };
    mocks.context.mockResolvedValue(linkedContext());
    view.rerender(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    let resolveSave!: (value: unknown) => void;
    mocks.linkedSave.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: choiceContent["forest-story"].steps[0].options[0],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await waitFor(() => expect(mocks.linkedSave).toHaveBeenCalledTimes(1));
    mocks.user = null;
    view.rerender(<PlayDetailPage contentKey="forest-story" videoId={linkedVideoId} />);
    await act(async () => resolveSave(linkedRecord()));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "로그인" })).toBeInTheDocument();
  });
});
describe("relationship choice from home", () => {
  const item = { ...linkedItem, key: "relationship", title: "마음 한 걸음" };
  const firstOption = choiceContent.relationship.steps[0].options[0];
  beforeEach(() => mocks.catalog.mockResolvedValue({ items: [item] }));
  it("resumes through login only for a home visitor; a plain address still permits guest choices", async () => {
    mocks.user = null;
    const view = render(<PlayDetailPage contentKey="relationship" fromHome />);
    const login = await screen.findByRole("link", { name: "로그인" });
    expect(
      new URL(login.getAttribute("href")!, location.origin).searchParams.get("redirectTo"),
    ).toBe("/play/relationship?from=home");
    expect(screen.getByRole("link", { name: "홈으로" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("button", { name: firstOption })).not.toBeInTheDocument();
    view.rerender(<PlayDetailPage contentKey="relationship" />);
    expect(await screen.findByRole("button", { name: firstOption })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "홈으로" })).not.toBeInTheDocument();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("reuses the request after a lost response and starts a distinct run on explicit restart", async () => {
    mocks.save.mockRejectedValue(new Error("저장 응답을 받지 못했어요."));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PlayDetailPage contentKey="relationship" fromHome />);
    fireEvent.click(await screen.findByRole("button", { name: firstOption }));
    const saveButton = screen.getByRole("button", { name: "기록 저장" });
    fireEvent.click(saveButton);
    await screen.findByRole("alert");
    const request = mocks.save.mock.calls[0][0].data.requestId;
    expect(screen.getByRole("button", { name: "이전 선택으로" })).toBeDisabled();
    fireEvent.click(saveButton);
    await screen.findByRole("alert");
    expect(mocks.save.mock.calls[1][0].data.requestId).toBe(request);
    fireEvent.click(screen.getByRole("button", { name: "새로 시작" }));
    fireEvent.click(screen.getByRole("button", { name: firstOption }));
    mocks.save.mockResolvedValueOnce({
      ...linkedRecord([0]),
      contentKey: "relationship",
      videoOrigin: null,
    });
    fireEvent.click(saveButton);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/play/$contentKey",
        params: { contentKey: "relationship" },
        search: { recordId: linkedRecordId, from: "home" },
        replace: true,
      }),
    );
    const newRequest = mocks.save.mock.calls[2][0].data;
    expect(newRequest.requestId).not.toBe(request);
    expect(newRequest.expectedActorId).toBe(mocks.user!.id);
  });
});
describe("unavailable direct frozen choice records", () => {
  const direct = (answers = [0, 1, 2]): PlaySession => ({
    ...linkedRecord(answers),
    videoOrigin: null,
  });
  beforeEach(() => {
    mocks.catalog.mockResolvedValue({ items: [] });
    mocks.get.mockResolvedValue(direct());
    mocks.list.mockResolvedValue({ items: [direct()] });
  });
  it("keeps a record-view entry for a frozen direct record absent from the public catalog", async () => {
    render(<PlayHubPage />);
    expect(await screen.findByRole("link", { name: "기록 보기" })).toHaveAttribute(
      "href",
      `/play/$contentKey?recordId=${linkedRecordId}`,
    );
    expect(screen.queryByRole("link", { name: "이어 하기" })).not.toBeInTheDocument();
  });
  it("shows owned frozen results read-only and allows confirmed deletion without starting or saving", async () => {
    mocks.remove.mockResolvedValue({ deleted: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PlayDetailPage contentKey="forest-story" recordId={linkedRecordId} />);
    expect(await screen.findByRole("heading", { name: "내가 고른 이야기" })).toBeInTheDocument();
    for (let i = 0; i < 3; i++)
      expect(
        screen.getByText(choiceContent["forest-story"].steps[i].reflections[i]),
      ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "기록 저장" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "새로 시작" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "이전 선택으로" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "기록 삭제" }));
    await waitFor(() =>
      expect(mocks.remove).toHaveBeenCalledWith({
        data: expect.objectContaining({ id: linkedRecordId, revision: 2 }),
      }),
    );
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.linkedSave).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });
  it("does not steal focus when a frozen record arrives asynchronously", async () => {
    let finish!: (value: PlaySession) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <>
        <button>다른 동작</button>
        <PlayDetailPage contentKey="forest-story" recordId={linkedRecordId} />
      </>,
    );
    const outside = screen.getByRole("button", { name: "다른 동작" });
    outside.focus();
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    await act(async () => finish(direct()));
    expect(screen.getByRole("heading", { name: "내가 고른 이야기" })).toBeInTheDocument();
    expect(outside).toHaveFocus();
  });
  it("does not show another content key or a delayed previous account's frozen result", async () => {
    mocks.get.mockResolvedValueOnce({ ...direct(), contentKey: "relationship" });
    const view = render(<PlayDetailPage contentKey="forest-story" recordId={linkedRecordId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("다른 콘텐츠");
    expect(screen.queryByRole("heading", { name: "내가 고른 이야기" })).not.toBeInTheDocument();
    let finish!: (value: PlaySession) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.user = { id: "owner-b" };
    view.rerender(<PlayDetailPage contentKey="forest-story" recordId={linkedRecordId} />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    mocks.user = null;
    view.rerender(<PlayDetailPage contentKey="forest-story" recordId={linkedRecordId} />);
    await act(async () => finish(direct()));
    expect(screen.getByRole("link", { name: "로그인" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "내가 고른 이야기" })).not.toBeInTheDocument();
    expect(
      screen.queryByText(choiceContent["forest-story"].steps[0].reflections[0]),
    ).not.toBeInTheDocument();
  });
});
describe("play interaction and records", () => {
  it("returns anonymous visitors to the selected saved record after login without reading it early", async () => {
    mocks.user = null;
    const recordId = "11111111-1111-4111-8111-111111111111";
    render(<PlayDetailPage contentKey="2048" recordId={recordId} />);
    const link = await screen.findByRole("link", { name: "로그인" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe(`/play/2048?recordId=${recordId}`);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("returns an anonymous fresh game visitor to the same game rather than the default profile", async () => {
    mocks.user = null;
    render(<PlayDetailPage contentKey="2048" />);
    const link = await screen.findByRole("link", { name: "로그인" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe("/play/2048");
  });
  it("supports keyboard and touch play with labelled controls", async () => {
    function Demo() {
      const [value, setValue] = useState(tile);
      return <Tiles value={value} onChange={setValue} />;
    }
    const { container } = render(<Demo />);
    fireEvent.keyDown(screen.getByRole("group", { name: /2048 게임판/ }), { key: "ArrowLeft" });
    expect(screen.getByRole("status")).toHaveTextContent("점수 4");
    const board = screen.getByRole("group", { name: /2048 게임판/ });
    fireEvent.touchStart(board, { touches: [{ clientX: 10, clientY: 20 }] });
    fireEvent.touchEnd(board, { changedTouches: [{ clientX: 90, clientY: 20 }] });
    expect(screen.getByRole("status")).toHaveTextContent("점수");
    const audit = await axe(container);
    expect(audit.violations, JSON.stringify(audit.violations)).toEqual([]);
  });
  it("honors reduced motion while allowing keyboard placement and a finished tower", async () => {
    function Demo() {
      const [value, setValue] = useState(newTower());
      return <Tower value={value} onChange={setValue} />;
    }
    render(<Demo />);
    expect(screen.getByRole("button", { name: "자동 이동 켜기" })).toBeDisabled();
    const board = screen.getByRole("group", { name: /탑쌓기 게임판/ });
    for (let i = 0; i < 10; i++) fireEvent.keyDown(board, { key: "ArrowRight" });
    fireEvent.keyDown(board, { key: " " });
    expect(screen.getByRole("status")).toHaveTextContent("1층");
  });
  it("preserves the board after failed save and routes a successful save to its resumable record", async () => {
    mocks.save
      .mockRejectedValueOnce(new Error("저장하지 못했어요. 다시 시도해 주세요."))
      .mockImplementationOnce(async ({ data }: { data: { state: TileState } }) => ({
        id: "new-record",
        contentKey: "2048",
        state: data.state,
        revision: 1,
      }));
    render(<PlayDetailPage contentKey="2048" />);
    await screen.findByRole("button", { name: "기록 저장" });
    fireEvent.click(screen.getByRole("button", { name: "← 왼쪽" }));
    const before = screen.getByRole("group", { name: /2048 게임판/ }).textContent;
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("group", { name: /2048 게임판/ }).textContent).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "기록 저장" }));
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ search: { recordId: "new-record" } }),
      ),
    );
  });
  it("clears a loaded account record immediately on account change and ignores a late old read", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<PlayDetailPage contentKey="2048" recordId="old-record" />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    mocks.user = null;
    rerender(<PlayDetailPage contentKey="2048" recordId="old-record" />);
    await act(async () => {
      finish({
        id: "old-record",
        contentKey: "2048",
        state: { ...tile, score: 9876 },
        revision: 1,
      });
    });
    expect(screen.queryByText(/9876/)).not.toBeInTheDocument();
    expect(screen.getByText(/이 기록을 열려면/)).toBeInTheDocument();
  });
  it("shows only returned usable content and requires sign in to retain records", async () => {
    mocks.user = null;
    render(<PlayHubPage />);
    await screen.findByRole("heading", { name: "2048" });
    expect(screen.queryByText("AI 마음 대화")).not.toBeInTheDocument();
    expect(screen.getByText(/로그인하면 진행 내용을 저장/)).toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
