import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { RoomParams } from "@/lib/consult-room";
import { ConsultRoom } from "./consult-room";

const mock = vi.hoisted(() => ({
  actor: "",
  invalidate: () => {},
  result: vi.fn(),
  review: vi.fn(),
  unsubscribe: vi.fn(),
  config: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mock.actor ? { id: mock.actor } : null, loading: false }),
}));
vi.mock("@/components/room-call", () => ({ RoomCall: () => <div>통화 메뉴</div> }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    ...props
  }: {
    to: string;
    children: ReactNode;
    "aria-label"?: string;
    target?: string;
    rel?: string;
  }) => (
    <a href={to} aria-label={props["aria-label"]} target={props.target} rel={props.rel}>
      {children}
    </a>
  ),
  useBlocker: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (name: string, args: RoomParams) =>
      name === "consult_misses"
        ? mock.review(args)
        : { abortSignal: () => mock.result(name, args) },
    channel: () => ({
      on: (_: string, config: unknown, notify: () => void) => {
        mock.config(config);
        mock.invalidate = notify;
        return { subscribe: () => {} };
      },
    }),
    removeChannel: () => mock.unsubscribe(),
  },
}));

const bookingId = "f4624c58-10d8-4ab7-bd79-abea7950cd89";
const actor = "4aabf134-0db2-408d-b499-d982bad93a07";
const other = "70efb2e4-f852-4c8a-9b73-17cc3462804f";
const current = {
  bookingId,
  role: "customer",
  mode: "scheduled",
  counselorName: "별",
  stage: "active",
  serverTime: "2026-12-25T00:00:00Z",
  opensAt: "2026-12-25T00:00:00Z",
  endsAt: "2026-12-25T00:30:00Z",
  joined: true,
  peerJoined: true,
  peerSeen: 0,
  messages: [],
  hasMore: false,
};
const ok = (overrides: Record<string, unknown> = {}) => ({
  status: 200,
  error: null,
  data: { ...current, ...overrides },
});
const denied = { status: 403, error: { code: "42501", message: "private error" }, data: null };
const sample = {
  seq: 1,
  mine: true,
  body: "상담 내용",
  nonce: "db41b574-e4de-4dd2-b7b9-59fe1adc638c",
  sentAt: current.serverTime,
};

describe("공유 상담방", () => {
  beforeEach(() => {
    mock.actor = actor;
    mock.result.mockReset();
    mock.review.mockReset();
    mock.invalidate = () => {};
  });
  it("shows entry guidance while waiting, then updates the same room from review through transfer confirmation", async () => {
    let stage = "waiting";
    let status = "open";
    mock.result.mockImplementation(async () =>
      ok({
        mode: "instant",
        stage,
        peerJoined: false,
        serverTime: stage === "waiting" ? current.serverTime : current.endsAt,
      }),
    );
    mock.review.mockImplementation(async () => ({
      data: {
        actorId: actor,
        hasMore: false,
        items: [
          {
            bookingId,
            kind: "teacher_absent",
            guestJoined: true,
            teacherJoined: false,
            occurredAt: current.endsAt,
            amount: 30000,
            status,
            reason: "비공개 메모",
          },
        ],
      },
      error: null,
    }));
    render(<ConsultRoom bookingId={bookingId} />);
    expect(await screen.findByText(/나가도 입장 기록은 남아요/)).toBeVisible();
    expect(screen.getByRole("link", { name: /고객센터/ })).toHaveAttribute("href", "/support");
    expect(mock.review).not.toHaveBeenCalled();
    stage = "ended";
    act(() => mock.invalidate());
    expect(await screen.findByText("운영팀 검토 대상")).toBeVisible();
    expect(mock.review).toHaveBeenCalledWith({
      _actor: actor,
      _booking: bookingId,
      _action: "mine",
    });
    expect(screen.queryByText(/상담 기록|비공개 메모/)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    status = "refund_pending";
    stage = "cancelled";
    act(() => mock.invalidate());
    expect(await screen.findByText("환불 승인 · 송금 대기")).toBeVisible();
    expect(screen.getByText(/30,000원 환불이 승인/)).toBeVisible();
    expect(screen.queryByText("환불 완료")).toBeNull();
    status = "refunded";
    act(() => mock.invalidate());
    expect(await screen.findByText("환불 완료")).toBeVisible();
    expect(screen.getByText(/환불 송금을 완료했다고 기록/)).toBeVisible();
    expect(screen.getByRole("link", { name: "고객센터에 문의" })).toHaveAttribute(
      "href",
      "/support",
    );
  });
  it("rejects stale participant data, retries on demand, and describes both absences neutrally", async () => {
    mock.result.mockResolvedValue(
      ok({
        mode: "instant",
        role: "teacher",
        stage: "ended",
        joined: false,
        peerJoined: false,
        serverTime: current.endsAt,
      }),
    );
    const row = {
      bookingId,
      kind: "both_absent",
      guestJoined: false,
      teacherJoined: false,
      occurredAt: current.endsAt,
      amount: 30000,
      status: "closed",
    };
    mock.review
      .mockResolvedValueOnce({
        data: { actorId: other, hasMore: false, items: [row] },
        error: null,
      })
      .mockResolvedValue({ data: { actorId: actor, hasMore: false, items: [row] }, error: null });
    render(<ConsultRoom bookingId={bookingId} />);
    expect(await screen.findByText("처리 상태를 확인하지 못했어요.")).toBeVisible();
    expect(screen.queryByText("검토 종료")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
    expect(await screen.findByText("검토 종료")).toBeVisible();
    expect(screen.getByText(/두 분 모두 입장 기록이 없어요/)).toBeVisible();
    expect(screen.queryByText(/손님만/)).toBeNull();
  });
  it.each([
    { mode: "scheduled", joined: true, peerJoined: false },
    { mode: "instant", joined: false, peerJoined: true },
    { mode: "instant", joined: true, peerJoined: true },
  ])("doesn't query for an ineligible room %o", async (room) => {
    mock.result.mockResolvedValue(ok({ ...room, stage: "ended", serverTime: current.endsAt }));
    render(<ConsultRoom bookingId={bookingId} />);
    await screen.findByRole("link", { name: "내 예약 보기" });
    expect(mock.review).not.toHaveBeenCalled();
    expect(screen.queryByText("운영팀 검토 대상")).toBeNull();
  });
  it("opens at the scheduled time, waits for both arrivals and stops the composer when the server closes", async () => {
    let stage = "upcoming";
    let joined = false;
    mock.result.mockImplementation(async (_: string, p: RoomParams) => {
      if (p._action === "join") joined = true;
      return ok({
        stage,
        joined,
        peerJoined: stage === "active" || stage === "ended",
        opensAt: stage === "upcoming" ? "2026-12-25T00:15:00Z" : current.opensAt,
      });
    });
    const view = render(<ConsultRoom bookingId={bookingId} />);
    expect(await screen.findByText(/예약 시각이 되면/)).toBeVisible();
    expect(mock.config).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "*",
        table: "consult_signals",
        filter: "booking_id=eq." + bookingId,
      }),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    stage = "waiting";
    act(() => mock.invalidate());
    fireEvent.click(await screen.findByRole("button", { name: "상담방 입장" }));
    expect(await screen.findByText(/상대방이 입장하면/)).toBeVisible();
    expect(mock.result).toHaveBeenCalledWith(
      "consult_room",
      expect.objectContaining({ _booking: bookingId, _actor: actor, _action: "join" }),
    );
    stage = "active";
    act(() => mock.invalidate());
    expect(await screen.findByRole("textbox")).toBeVisible();
    expect(screen.getByText("통화 메뉴")).toBeVisible();
    expect(screen.getByRole("link", { name: "마이페이지" })).toHaveAttribute("href", "/mypage");
    const notes = screen.getByRole("link", { name: /상담 기록/ });
    expect(notes).toHaveAttribute("target", "_blank");
    expect(notes).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("button", { name: "상담 종료" })).toBeNull();
    stage = "ended";
    act(() => mock.invalidate());
    expect(await screen.findByText(/상담이 종료되어/)).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("통화 메뉴")).toBeNull();
    view.unmount();
    expect(mock.unsubscribe).toHaveBeenCalled();
  });
  it("preserves a failed send's nonce, ignores composing keystrokes, and syncs visible read receipts", async () => {
    const writes: RoomParams[] = [];
    let read = false;
    mock.result.mockImplementation(async (_: string, p: RoomParams) => {
      if (p._action === "send") {
        writes.push(p);
        if (writes.length === 1) throw new Error("timeout");
        return ok({ messages: [{ ...sample, nonce: p._nonce, body: p._body }] });
      }
      return ok({ peerSeen: read ? 1 : 0 });
    });
    render(<ConsultRoom bookingId={bookingId} />);
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "안녕하세요" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(writes).toHaveLength(0);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText(/전송 여부를/)).toBeVisible();
    expect(input).toHaveValue("안녕하세요");
    expect(input).toHaveAccessibleDescription(/전송 여부를 확인하지 못했어요/);
    fireEvent.click(screen.getByRole("button", { name: "메시지 다시 보내기" }));
    expect(await screen.findByText("미읽음")).toBeVisible();
    expect(input).toHaveValue("");
    expect(writes).toHaveLength(2);
    expect(writes[1]._nonce).toBe(writes[0]._nonce);
    expect(writes[1]._nonce).toBeTruthy();
    expect(writes[1]._body).toBe("안녕하세요");
    read = true;
    act(() => mock.invalidate());
    expect(await screen.findByText("읽음")).toBeVisible();
  });
  it("preserves long pastes and blocks Enter and form submission until the text fits", async () => {
    const user = userEvent.setup();
    mock.result.mockResolvedValue(ok({ role: "teacher" }));
    render(<ConsultRoom bookingId={bookingId} />);
    const input = await screen.findByRole("textbox", { name: "상담 메시지 입력" });
    const allowed = "나".repeat(2000);
    await user.click(input);
    await user.paste(allowed + "결론");
    expect(input).toHaveValue(allowed + "결론");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(/2자 초과/);
    const button = screen.getByRole("button", { name: "메시지 보내기" });
    expect(button).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.submit(input.closest("form")!);
    expect(mock.result.mock.calls.some(([, p]) => p._action === "send")).toBe(false);
    fireEvent.change(input, { target: { value: allowed } });
    expect(button).toBeEnabled();
    expect(input).toHaveAccessibleDescription(/최대 글자 수에 도달/);
    fireEvent.click(button);
    await waitFor(() => expect(input).toHaveValue(""));
    expect(mock.result).toHaveBeenCalledWith(
      "consult_room",
      expect.objectContaining({ _action: "send", _body: allowed }),
    );
  });
  it("keeps focus on the consultation notes link when a delayed send succeeds", async () => {
    let accept!: () => void;
    mock.result.mockImplementation(async (_: string, p: RoomParams) => {
      if (p._action === "send")
        await new Promise<void>((resolve) => {
          accept = resolve;
        });
      return ok();
    });
    render(<ConsultRoom bookingId={bookingId} />);
    const input = await screen.findByRole("textbox");
    input.focus();
    fireEvent.change(input, { target: { value: "감사합니다" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "메시지 보내는 중" })).toBeDisabled();
    const notes = screen.getByRole("link", { name: /상담 기록/ });
    notes.focus();
    await act(async () => accept());
    expect(input).toHaveValue("");
    expect(notes).toHaveFocus();
  });
  it("removes the transcript and draft synchronously on sign-out and never reveals RPC errors", async () => {
    mock.result.mockImplementation(async (_: string, p: RoomParams) =>
      p._actor === actor ? ok({ messages: p._after ? [] : [sample] }) : denied,
    );
    const { rerender } = render(<ConsultRoom bookingId={bookingId} />);
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "비밀 초안" } });
    expect(screen.getByText("상담 내용")).toBeVisible();
    mock.actor = "";
    rerender(<ConsultRoom bookingId={bookingId} />);
    expect(screen.queryByText("상담 내용")).toBeNull();
    expect(screen.queryByDisplayValue("비밀 초안")).toBeNull();
    expect(screen.getByRole("link", { name: "로그인" })).toBeVisible();
    mock.actor = other;
    rerender(<ConsultRoom bookingId={bookingId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/접근할 수 없어요/);
    expect(screen.queryByText("상담 내용")).toBeNull();
    expect(screen.queryByText("private error")).toBeNull();
  });
  it("uses the same soft-keyboard rules as inquiry and returns to the live request", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    mock.result.mockImplementation(async () => ok({ mode: "instant" }));
    render(<ConsultRoom bookingId={bookingId} />);
    const input = await screen.findByRole("textbox");
    expect(screen.getByRole("link", { name: "실시간 상담" })).toHaveAttribute("href", "/instant");
    fireEvent.change(input, { target: { value: "줄을 바꾸려고요" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mock.result.mock.calls.every(([, p]) => p._action !== "send")).toBe(true);
    expect(input).toHaveValue("줄을 바꾸려고요");
  });
  it("does not imply that a missed appointment has a completed transcript", async () => {
    mock.result.mockImplementation(async () =>
      ok({ stage: "ended", joined: false, peerJoined: true }),
    );
    render(<ConsultRoom bookingId={bookingId} />);
    expect(await screen.findByText(/입장할 수 있는 시간이 지났어요/)).toBeVisible();
    expect(screen.queryByText(/상담이 종료되어/)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("requires explicit teacher confirmation to end an instant consultation", async () => {
    let finished = false;
    let confirmFinish!: () => void;
    mock.result.mockImplementation(async (_: string, p: RoomParams) => {
      if (p._action === "finish") {
        await new Promise<void>((resolve) => {
          confirmFinish = resolve;
        });
        finished = true;
      }
      return ok({ role: "teacher", mode: "instant", stage: finished ? "ended" : "active" });
    });
    render(<ConsultRoom bookingId={bookingId} />);
    const button = await screen.findByRole("button", { name: "상담 종료" });
    expect(screen.getByRole("heading", { name: "손님과의 상담" })).toBeVisible();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "마지막으로 알려드릴게요." },
    });
    fireEvent.click(button);
    expect(await screen.findByText(/보내지 않은 메시지가 사라져요/)).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "계속 상담하기" }));
    expect(screen.getByRole("textbox")).toHaveValue("마지막으로 알려드릴게요.");
    expect(finished).toBe(false);
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "종료 확정" }));
    expect(await screen.findByRole("button", { name: "종료 확인 중…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "메시지 보내기" })).toBeDisabled();
    expect(screen.getByRole("textbox")).toHaveValue("마지막으로 알려드릴게요.");
    await act(async () => confirmFinish());
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(finished).toBe(true);
    expect(screen.getByRole("link", { name: "선생님 대시보드" })).toHaveAttribute(
      "href",
      "/counselor-dashboard",
    );
  });
});
