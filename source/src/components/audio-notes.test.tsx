import { webcrypto, createHash } from "node:crypto";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { AudioNoteView } from "@/lib/audio-notes";
const mock = vi.hoisted(() => ({
  actor: "10000000-0000-4000-8000-000000000001" as string | null,
  loading: false,
  error: null as string | null,
  retry: vi.fn(),
  navigate: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  consent: vi.fn(),
  attach: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
  refresh: undefined as (() => void) | undefined,
  invalidate: undefined as (() => void) | undefined,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mock.navigate,
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, string>;
    children: ReactNode;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mock.actor ? { id: mock.actor } : null,
    loading: mock.loading,
    error: mock.error,
    retryConnection: mock.retry,
  }),
}));
vi.mock("@/lib/use-audio-note-events", () => ({
  useAudioNoteEvents: (
    _actor: string,
    _booking: string,
    refresh: () => void,
    invalidate: () => void,
  ) => {
    mock.refresh = refresh;
    mock.invalidate = invalidate;
  },
}));
vi.mock("@/lib/audio-notes.functions", () => ({
  listAudioNotesFn: mock.list,
  getAudioNoteFn: mock.get,
  setAudioNoteConsentFn: mock.consent,
  attachAudioNoteFn: mock.attach,
  deleteAudioNoteFn: mock.remove,
  readAudioNoteFn: mock.read,
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
import { AudioNotePlayer, AudioNotes, AudioNoteSession } from "./audio-notes";
const actor = "10000000-0000-4000-8000-000000000001",
  booking = "20000000-0000-4000-8000-000000000001";
const initial: AudioNoteView = {
  actorId: actor,
  bookingId: booking,
  peerLabel: "합성 상대",
  amCustomer: true,
  consent: { mine: false, peer: false, revision: 0 },
  policy: { version: "synthetic-audio-24h-v1", retentionSeconds: 86400, syntheticOnly: true },
  available: false,
  note: null,
};
const note = {
  id: booking,
  state: "ready",
  title: "개인 합성 제목",
  revision: 1,
  createdAt: "2026-10-29T00:00:00Z",
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
  deletedAt: null,
} satisfies NonNullable<AudioNoteView["note"]>;
const activeView = {
  ...initial,
  available: true,
  consent: { mine: true, peer: true, revision: 1 },
  note,
};
const createUrl = vi.fn(() => "blob:private-synthetic"),
  revokeUrl = vi.fn();
function mockPlayback(
  segments: unknown = [
    { startMs: 100, endMs: 2100, text: "First synthetic sentence" },
    { startMs: 2900, endMs: 5200, text: "Second synthetic sentence" },
  ],
) {
  const bytes = Buffer.from("mock wav");
  mock.read.mockResolvedValue({
    actorId: actor,
    noteId: note.id,
    revision: 1,
    expiresAt: note.expiresAt,
    mime: "audio/wav",
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    base64: bytes.toString("base64"),
    durationMs: 5960,
    script: "Synthetic sample",
    segments,
  });
  mock.get.mockResolvedValue(activeView);
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.actor = actor;
  mock.loading = false;
  mock.error = null;
  mock.refresh = undefined;
  mock.invalidate = undefined;
  mock.get.mockResolvedValue(initial);
  mock.list.mockResolvedValue({ actorId: actor, items: [] });
  mock.consent.mockResolvedValue({ ...initial, consent: { mine: true, peer: false, revision: 1 } });
  vi.stubGlobal("crypto", webcrypto);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createUrl });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeUrl });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("private synthetic audio normal use and lifecycle", () => {
  it("supports keyboard segment seeking, pause retention, silent gaps and end clearing", async () => {
    mockPlayback();
    const user = userEvent.setup();
    const rendered = render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    await user.click(screen.getByRole("button", { name: "음성 불러오기" }));
    const first = await screen.findByRole("button", { name: /First synthetic sentence/ });
    const second = screen.getByRole("button", { name: /Second synthetic sentence/ });
    const element = rendered.container.querySelector("audio")!;
    expect(first).not.toHaveAttribute("aria-current");
    first.focus();
    await user.keyboard("{Enter}");
    expect(element.currentTime).toBe(0.1);
    expect(first).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("button", { name: "일시정지" }));
    expect(first).toHaveAttribute("aria-current", "true");
    element.currentTime = 2.1;
    fireEvent.timeUpdate(element);
    expect(first).not.toHaveAttribute("aria-current");
    expect(second).not.toHaveAttribute("aria-current");
    second.focus();
    await user.keyboard(" ");
    expect(element.currentTime).toBe(2.9);
    expect(second).toHaveAttribute("aria-current", "true");
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "1번째 발화부터 재생" }));
    expect(element.currentTime).toBe(0.1);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    element.currentTime = 5.96;
    fireEvent.ended(element);
    expect(second).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("slider", { name: "재생 위치" })).toHaveValue("5.96");
  });
  it("keeps another booking's note and bytes out of this session", async () => {
    mockPlayback();
    mock.get.mockResolvedValue({ ...activeView, bookingId: "other-booking" });
    const view = render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    await screen.findByRole("alert");
    expect(screen.queryByText(note.title)).toBeNull();
    view.unmount();
    render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    await screen.findByRole("alert");
    expect(createUrl).not.toHaveBeenCalled();
  });
  it("retries account verification from the current note", () => {
    mock.error = "계정 확인 실패";
    render(<AudioNotes bookingId={booking} />);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(mock.retry).toHaveBeenCalledTimes(1);
    expect(mock.navigate).not.toHaveBeenCalled();
  });
  it.each([
    [{ startMs: 0, endMs: Infinity, text: "Private invalid transcript" }],
    [{ startMs: 0, endMs: 6000, text: "Private invalid transcript" }],
    [
      { startMs: 100, endMs: 1000, text: "Private invalid transcript" },
      { startMs: 900, endMs: 2000, text: "Overlap" },
    ],
  ])("rejects invalid metadata before allocating any Blob %#", async (...segments) => {
    mockPlayback(segments);
    render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    await screen.findByRole("alert");
    expect(createUrl).not.toHaveBeenCalled();
    expect(screen.queryByText("Private invalid transcript")).not.toBeInTheDocument();
  });
  it("clears segments and releases media source if decoded duration contradicts metadata", async () => {
    mockPlayback();
    const rendered = render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    await screen.findByRole("button", { name: /Second synthetic sentence/ });
    const element = rendered.container.querySelector("audio")!;
    Object.defineProperty(element, "duration", { configurable: true, value: 4 });
    fireEvent.loadedMetadata(element);
    expect(await screen.findByRole("alert")).toHaveTextContent("재생 구간");
    expect(screen.queryByTestId("audio-segment")).not.toBeInTheDocument();
    expect(element).not.toHaveAttribute("src");
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-synthetic");
  });
  it("clears segments, highlights and decoded media when hidden then permits a fresh authorized load", async () => {
    mockPlayback();
    const rendered = render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    fireEvent.click(await screen.findByRole("button", { name: /First synthetic sentence/ }));
    const element = rendered.container.querySelector("audio")!;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.queryAllByTestId("audio-segment")).toHaveLength(0);
    expect(element).not.toHaveAttribute("src");
    visibility.mockReturnValue("visible");
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    const first = await screen.findByRole("button", { name: /First synthetic sentence/ });
    expect(first).not.toHaveAttribute("aria-current");
    expect(mock.read).toHaveBeenCalledTimes(2);
  });
  it("removes loaded transcript and Blob on account switch instead of retaining old segments", async () => {
    mockPlayback();
    const rendered = render(<AudioNotes bookingId={booking} />);
    fireEvent.click(await screen.findByRole("button", { name: "음성 불러오기" }));
    await screen.findByRole("button", { name: /First synthetic sentence/ });
    const element = rendered.container.querySelector("audio")!;
    mock.actor = "10000000-0000-4000-8000-000000000002";
    mock.get.mockRejectedValue(new Error("이 상담의 참여자만 이용할 수 있어요."));
    rendered.rerender(<AudioNotes bookingId={booking} />);
    await screen.findByRole("alert");
    expect(screen.queryAllByTestId("audio-segment")).toHaveLength(0);
    expect(element).not.toHaveAttribute("src");
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-synthetic");
  });
  it("drops loaded segments and highlights when its expiry timer fires without changing the note", async () => {
    mockPlayback();
    const originalTimeout = window.setTimeout.bind(window);
    let expire!: () => void;
    vi.spyOn(window, "setTimeout").mockImplementation(((
      callback: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof callback === "function" && delay && delay > 100000)
        expire = callback as () => void;
      return originalTimeout(callback, delay, ...args);
    }) as typeof window.setTimeout);
    const unavailable = vi.fn();
    const rendered = render(
      <AudioNotePlayer
        actorId={actor}
        bookingId={booking}
        note={note}
        onUnavailable={unavailable}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    fireEvent.click(await screen.findByRole("button", { name: /Second synthetic sentence/ }));
    const element = rendered.container.querySelector("audio")!;
    act(() => expire());
    expect(screen.queryAllByTestId("audio-segment")).toHaveLength(0);
    expect(rendered.container.querySelector("audio")).toBeNull();
    expect(element).not.toHaveAttribute("src");
    expect(unavailable).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-synthetic");
  });
  it("ignores a delayed play error after access has been invalidated", async () => {
    mockPlayback();
    let reject!: (error: Error) => void;
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(
      () =>
        new Promise((_resolve, no) => {
          reject = no;
        }),
    );
    render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    fireEvent.click(await screen.findByRole("button", { name: /^재생$/ }));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => reject(new Error("old media aborted")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId("audio-segment")).toHaveLength(0);
  });
  it("automatically replaces anonymous entry with its login destination without loading private metadata", () => {
    mock.actor = null;
    const view = render(<AudioNotes bookingId={booking} />);
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/login",
      search: { redirectTo: "/audio-notes?bookingId=" + booking },
      replace: true,
    });
    view.rerender(<AudioNotes bookingId={booking} />);
    expect(mock.navigate).toHaveBeenCalledTimes(1);
    expect(mock.get).not.toHaveBeenCalled();
    expect(mock.list).not.toHaveBeenCalled();
  });
  it("waits for authentication and keeps a restored session on its destination", async () => {
    mock.actor = null;
    mock.loading = true;
    const view = render(<AudioNotes bookingId={booking} />);
    expect(screen.getByRole("status")).toHaveTextContent("계정 확인 중");
    expect(mock.navigate).not.toHaveBeenCalled();
    expect(mock.get).not.toHaveBeenCalled();
    mock.loading = false;
    mock.actor = actor;
    view.rerender(<AudioNotes bookingId={booking} />);
    await screen.findByText("합성 상대");
    expect(mock.navigate).not.toHaveBeenCalled();
    expect(mock.get).toHaveBeenCalledWith({ data: { bookingId: booking } });
  });
  it("shows authentication failure without a redirect loop or private request", () => {
    mock.actor = null;
    mock.error = "로그인에 연결하지 못했어요.";
    render(<AudioNotes bookingId={booking} />);
    expect(screen.getByRole("alert")).toHaveTextContent(mock.error);
    expect(mock.navigate).not.toHaveBeenCalled();
    expect(mock.get).not.toHaveBeenCalled();
  });
  it("removes stale private content and returns to login when its session ends", async () => {
    const view = render(<AudioNotes bookingId={booking} />);
    await screen.findByText("합성 상대");
    mock.actor = null;
    view.rerender(<AudioNotes bookingId={booking} />);
    expect(screen.queryByText("합성 상대")).not.toBeInTheDocument();
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/login",
      search: { redirectTo: "/audio-notes?bookingId=" + booking },
      replace: true,
    });
  });
  it("drops malformed booking input instead of sending it to authentication or private APIs", () => {
    mock.actor = null;
    render(<AudioNotes bookingId="bad&redirectTo=https://untrusted.invalid" />);
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/login",
      search: { redirectTo: "/audio-notes" },
      replace: true,
    });
    expect(mock.get).not.toHaveBeenCalled();
  });
  it("requires an explicit consent change and both participants before attaching", async () => {
    render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    await screen.findByRole("checkbox");
    expect(screen.getByRole("button", { name: "동의 저장" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "합성 음성 연결" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(mock.consent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "동의 저장" }));
    await waitFor(() => expect(mock.consent).toHaveBeenCalledTimes(1));
    expect(mock.consent.mock.calls[0][0].data).toMatchObject({
      bookingId: booking,
      granted: true,
      expectedRevision: 0,
    });
  });
  it("retains title after failed attachment and retries the same request without double sending", async () => {
    mock.get.mockResolvedValue({ ...initial, consent: { mine: true, peer: true, revision: 1 } });
    mock.attach.mockRejectedValue(new Error("응답을 받지 못했어요."));
    render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "노트 제목" }), {
      target: { value: "보존할 제목" },
    });
    fireEvent.click(screen.getByRole("button", { name: "합성 음성 연결" }));
    fireEvent.click(screen.getByRole("button", { name: "합성 음성 연결" }));
    await screen.findByRole("alert");
    expect(mock.attach).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "노트 제목" })).toHaveValue("보존할 제목");
    fireEvent.click(screen.getByRole("button", { name: "합성 음성 연결" }));
    await waitFor(() => expect(mock.attach).toHaveBeenCalledTimes(2));
    expect(mock.attach.mock.calls[0][0].data.requestId).toBe(
      mock.attach.mock.calls[1][0].data.requestId,
    );
  });
  it("rechecks consent after receiving bytes and never creates a Blob for revoked content", async () => {
    const bytes = Buffer.from("mock wav");
    mock.read.mockResolvedValue({
      actorId: actor,
      noteId: note.id,
      revision: 1,
      expiresAt: note.expiresAt,
      mime: "audio/wav",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      base64: bytes.toString("base64"),
      durationMs: 5960,
      script: "Synthetic sample",
      segments: [
        { startMs: 100, endMs: 2100, text: "First synthetic sentence" },
        { startMs: 2900, endMs: 5200, text: "Second synthetic sentence" },
      ],
    });
    mock.get.mockResolvedValue({
      ...activeView,
      available: false,
      note: { ...note, state: "withdrawn", title: null },
    });
    render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    await screen.findByRole("alert");
    expect(createUrl).not.toHaveBeenCalled();
  });
  it("loads a private Blob, seeks a section and revokes it on unmount", async () => {
    const bytes = Buffer.from("mock wav");
    mock.read.mockResolvedValue({
      actorId: actor,
      noteId: note.id,
      revision: 1,
      expiresAt: note.expiresAt,
      mime: "audio/wav",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      base64: bytes.toString("base64"),
      durationMs: 5960,
      script: "Synthetic sample",
      segments: [
        { startMs: 100, endMs: 2100, text: "First synthetic sentence" },
        { startMs: 2900, endMs: 5200, text: "Second synthetic sentence" },
      ],
    });
    mock.get.mockResolvedValue(activeView);
    const rendered = render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    const load = screen.getByRole("button", { name: "음성 불러오기" });
    load.focus();
    fireEvent.click(load);
    await waitFor(() => expect(screen.getByRole("button", { name: /^재생$/ })).toHaveFocus());
    fireEvent.click(await screen.findByRole("button", { name: /Second synthetic sentence/ }));
    expect(rendered.container.querySelector("audio")?.currentTime).toBe(2.9);
    expect(screen.getByRole("slider", { name: "재생 위치" })).toHaveAttribute(
      "aria-valuetext",
      "2.9초, 전체 6.0초",
    );
    expect(rendered.container.querySelector("audio")?.src).toBe("blob:private-synthetic");
    screen.getByRole("button", { name: /^재생$/ }).focus();
    fireEvent.error(rendered.container.querySelector("audio")!);
    await screen.findByRole("alert");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "음성 불러오기" })).toHaveFocus(),
    );
    expect(rendered.container.querySelector("audio")).toBeNull();
    rendered.unmount();
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-synthetic");
  });
  it("renders four explicitly scripted roles on opposite sides and links each turn to playback", async () => {
    mockPlayback([
      { startMs: 100, endMs: 1200, text: "Customer first turn", speaker: "customer" },
      { startMs: 1400, endMs: 2600, text: "Counselor first turn", speaker: "counselor" },
      { startMs: 2800, endMs: 4100, text: "Customer second turn", speaker: "customer" },
      { startMs: 4300, endMs: 5600, text: "Counselor second turn", speaker: "counselor" },
    ]);
    const rendered = render(
      <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
    const turns = await screen.findAllByTestId("audio-segment");
    expect(turns).toHaveLength(4);
    expect(turns[0]).toHaveAccessibleName(/고객 역할.*00:00.1.*Customer first turn/);
    expect(turns[1]).toHaveAccessibleName(/상담사 역할.*00:01.4.*Counselor first turn/);
    expect(turns[0].parentElement).toHaveAttribute("data-speaker", "customer");
    expect(turns[0].parentElement).toHaveClass("ml-8");
    expect(turns[1].parentElement).toHaveAttribute("data-speaker", "counselor");
    expect(turns[1].parentElement).toHaveClass("mr-8");
    const user = userEvent.setup();
    turns[2].focus();
    await user.keyboard("{Enter}");
    expect(rendered.container.querySelector("audio")?.currentTime).toBe(2.8);
    expect(turns[2]).toHaveAttribute("aria-current", "true");
    fireEvent.change(screen.getByRole("slider", { name: "재생 위치" }), {
      target: { value: "4.2" },
    });
    expect(rendered.container.querySelector('[aria-current="true"]')).toBeNull();
    rendered.unmount();
    expect(revokeUrl).toHaveBeenCalledWith("blob:private-synthetic");
  });
  it("removes private title and playback when the counterpart withdraws consent", async () => {
    mock.get.mockResolvedValue(activeView);
    render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    await screen.findByText("개인 합성 제목");
    mock.get.mockResolvedValue({
      ...activeView,
      available: false,
      note: { ...note, state: "withdrawn", title: null, revision: 2 },
    });
    act(() => mock.refresh?.());
    await screen.findByText("동의 철회 · 삭제됨");
    expect(screen.queryByText("개인 합성 제목")).not.toBeInTheDocument();
    expect(screen.queryByTestId("audio-note-player")).not.toBeInTheDocument();
  });
  it("ignores late reads and draft state after account switch", async () => {
    let resolve!: (value: AudioNoteView) => void;
    mock.get.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const rendered = render(<AudioNotes bookingId={booking} />);
    await waitFor(() => expect(mock.get).toHaveBeenCalled());
    mock.actor = "10000000-0000-4000-8000-000000000002";
    mock.get.mockRejectedValue(new Error("이 상담의 참여자만 이용할 수 있어요."));
    rendered.rerender(<AudioNotes bookingId={booking} />);
    await screen.findByRole("alert");
    await act(async () => resolve(activeView));
    expect(screen.queryByText("개인 합성 제목")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
  it.each(["hidden", "expired"])(
    "does not recreate a private Blob after a delayed authorization becomes %s",
    async (reason) => {
      const bytes = Buffer.from("mock wav");
      mock.read.mockResolvedValue({
        actorId: actor,
        noteId: note.id,
        revision: 1,
        expiresAt: note.expiresAt,
        mime: "audio/wav",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        base64: bytes.toString("base64"),
        durationMs: 5960,
        script: "Synthetic sample",
        segments: [{ startMs: 100, endMs: 2100, text: "First synthetic sentence" }],
      });
      let finish!: (value: AudioNoteView) => void;
      mock.get.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      render(
        <AudioNotePlayer actorId={actor} bookingId={booking} note={note} onUnavailable={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole("button", { name: "음성 불러오기" }));
      await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(1));
      if (reason === "hidden") {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        act(() => document.dispatchEvent(new Event("visibilitychange")));
      } else vi.spyOn(Date, "now").mockReturnValue(new Date(note.expiresAt).getTime() + 1);
      await act(async () => finish(activeView));
      expect(createUrl).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("합성 음성 재생")).not.toBeInTheDocument();
    },
  );
  it("masks private state immediately on a trusted access event while the replacement read is delayed", async () => {
    mock.get.mockResolvedValue(activeView);
    render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    await screen.findByText("개인 합성 제목");
    let finish!: (value: AudioNoteView) => void;
    mock.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      mock.invalidate?.();
      mock.refresh?.();
    });
    expect(screen.queryByText("개인 합성 제목")).not.toBeInTheDocument();
    expect(screen.queryByTestId("audio-note-player")).not.toBeInTheDocument();
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(2));
    await act(async () =>
      finish({
        ...activeView,
        available: false,
        note: { ...note, state: "withdrawn", title: null },
      }),
    );
    await screen.findByText("동의 철회 · 삭제됨");
  });
  it("does not let a read started before access invalidation restore private state", async () => {
    mock.get.mockResolvedValue(activeView);
    render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    await screen.findByText("개인 합성 제목");
    let finishEarlier!: (value: AudioNoteView) => void;
    let finishReplacement!: (value: AudioNoteView) => void;
    mock.get
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishEarlier = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishReplacement = resolve;
          }),
      );
    act(() => mock.refresh?.());
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(2));
    // Channel loss/offline invalidates without calling refresh. The read already
    // in flight belongs to the previous access state and cannot clear this mask.
    act(() => mock.invalidate?.());
    expect(screen.queryByText("개인 합성 제목")).not.toBeInTheDocument();
    await act(async () => finishEarlier(activeView));
    expect(screen.queryByText("개인 합성 제목")).not.toBeInTheDocument();
    expect(screen.queryByTestId("audio-note-player")).not.toBeInTheDocument();
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(3));
    await act(async () =>
      finishReplacement({
        ...activeView,
        available: false,
        note: { ...note, state: "withdrawn", title: null },
      }),
    );
    await screen.findByText("동의 철회 · 삭제됨");
  });
  it("keeps the current title and player mounted during an ordinary refresh", async () => {
    mock.get.mockResolvedValue(activeView);
    render(<AudioNoteSession actorId={actor} bookingId={booking} />);
    await screen.findByText("개인 합성 제목");
    const player = screen.getByTestId("audio-note-player");
    let finish!: (value: AudioNoteView) => void;
    mock.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => mock.refresh?.());
    await waitFor(() => expect(mock.get).toHaveBeenCalledTimes(2));
    expect(screen.getByText("개인 합성 제목")).toBeVisible();
    expect(screen.getByTestId("audio-note-player")).toBe(player);
    await act(async () => finish(activeView));
    expect(screen.getByTestId("audio-note-player")).toBe(player);
  });
});
