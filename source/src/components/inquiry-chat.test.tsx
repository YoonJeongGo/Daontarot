import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { InquiryPage, InquiryRoom } from "@/lib/inquiry-chat";
const mocks = vi.hoisted(() => ({
  actor: "10000000-0000-4000-8000-000000000001",
  authError: null as string | null,
  retry: vi.fn(),
  get: vi.fn(),
  phone: vi.fn(),
  mark: vi.fn(),
  send: vi.fn(),
  restriction: vi.fn(),
  restrict: vi.fn(),
  report: vi.fn(),
  openPurpose: vi.fn(),
  updatePurpose: vi.fn(),
  channels: [] as { change: () => void; status: (status: string) => void; closed: boolean }[],
  remove: vi.fn(),
  setAuth: vi.fn(),
  from: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  Link: ({
    children,
    to,
    params,
    search,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    resetScroll?: boolean;
  }) => {
    const { resetScroll: _resetScroll, ...props } = rest;
    return (
      <a
        href={
          to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? `$${key}`) +
          (search
            ? "?" +
              new URLSearchParams(
                Object.entries(search)
                  .filter(([, value]) => value != null)
                  .map(([key, value]) => [key, String(value)]),
              )
            : "")
        }
        {...props}
      >
        {children}
      </a>
    );
  },
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.actor ? { id: mocks.actor } : null,
    error: mocks.authError,
    retryConnection: mocks.retry,
    session: { access_token: "synthetic-test-token" },
    loading: false,
  }),
}));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: vi.fn() }));
vi.mock("@/lib/cancel-booking.functions", () => ({ cancelBookingFn: mocks.cancel }));
vi.mock("@/lib/inquiry-chat.functions", () => ({
  inquiryPhoneTrialFn: mocks.phone,
  getInquiryMessagesFn: mocks.get,
  markInquiryReadFn: mocks.mark,
  sendInquiryMessageFn: mocks.send,
  getInquiryRestrictionFn: mocks.restriction,
  restrictInquiryPeerFn: mocks.restrict,
  reportInquiryMessageFn: mocks.report,
  listInquiryRoomsFn: vi.fn(),
  openInquiryRoomFn: vi.fn(),
  openInquiryRoomWithPurposeFn: mocks.openPurpose,
  updateInquiryPurposeFn: mocks.updatePurpose,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: mocks.from,
    realtime: { setAuth: mocks.setAuth },
    channel: () => {
      const state = { change: () => {}, status: (_s: string) => {}, closed: false };
      mocks.channels.push(state);
      const channel = {
        on: (_event: unknown, _filter: unknown, callback: () => void) => {
          state.change = callback;
          return channel;
        },
        subscribe: (callback: (s: string) => void) => {
          state.status = callback;
          return channel;
        },
        state,
      };
      return channel;
    },
    removeChannel: (channel: { state: { closed: boolean } }) => {
      channel.state.closed = true;
      mocks.remove();
      return Promise.resolve("ok");
    },
  },
}));
import { ConversationSession, InquiryConversation } from "./inquiry-chat";
import { readInquiryInboxSearch } from "@/lib/inquiry-inbox-state";
import { useInquiryTimeline } from "@/lib/use-inquiry-chat";
const roomId = "30000000-0000-4000-8000-000000000001";
const room: InquiryRoom = {
  id: roomId,
  counselorId: "20000000-0000-4000-8000-000000000001",
  peerLabel: "합성 상담사",
  amCustomer: true,
  lastSeq: 0,
  updatedAt: "2026-10-27T00:00:00Z",
  lastMessagePreview: null,
  readSeq: 0,
  peerReadSeq: 0,
  unreadCount: 0,
  canSend: true,
  peerRestrictedByMe: false,
  bookingIds: [],
};
const page = (
  messages: InquiryPage["messages"] = [],
  overrides: Partial<InquiryPage> = {},
): InquiryPage => ({
  actorId: mocks.actor,
  room: { ...room, lastSeq: messages.at(-1)?.seq ?? 0 },
  messages,
  hasEarlier: false,
  hasMore: false,
  ...overrides,
});
const message = (seq: number, body = String(seq)) => ({
  seq,
  body,
  mine: false,
  createdAt: "2026-10-27T00:00:00Z",
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.channels = [];
  mocks.authError = null;
  mocks.actor = "10000000-0000-4000-8000-000000000001";
  mocks.get.mockResolvedValue(page());
  mocks.mark.mockImplementation(({ data }) =>
    Promise.resolve({ actorId: mocks.actor, readSeq: data.throughSeq }),
  );
  mocks.setAuth.mockResolvedValue(undefined);
  mocks.restriction.mockResolvedValue({
    actorId: mocks.actor,
    restricted: false,
    reason: "",
    revision: 0,
  });
  mocks.send.mockResolvedValue({ actorId: mocks.actor, seq: 1, duplicate: false });
  mocks.restrict.mockReset();
  sessionStorage.clear();
});
async function openRestriction() {
  await screen.findByTestId("inquiry-message-input");
  fireEvent.click(screen.getByRole("button", { name: "더보기" }));
  fireEvent.click(screen.getByText("메시지 수신 제한", { selector: "summary" }));
  return screen.findByLabelText("제한 또는 해제 사유");
}
it("keeps ordinary inquiries free of phone trial controls and provider reads", async () => {
  mocks.get.mockResolvedValue(page());
  render(<InquiryConversation roomId={roomId} />);
  fireEvent.click(await screen.findByRole("button", { name: "더보기" }));
  expect(await screen.findByText(/예약 시간과 이용 방법을 묻는 일반 문의/)).toBeVisible();
  expect(screen.queryByRole("region", { name: "전화 연결 시험" })).not.toBeInTheDocument();
  expect(mocks.phone).not.toHaveBeenCalled();
});

it("reads an enabled room, retries an ambiguous request with the same ID, withdraws and rereads", async () => {
  mocks.get.mockResolvedValue(page([], { room: { ...room, phoneTrialEnabled: true } }));
  let saved: { id: string; status: "requested" | "withdrawn" } | null = null;
  const sent: string[] = [];
  mocks.phone.mockImplementation(async ({ data }) => {
    if (data.actorId !== mocks.actor || data.roomId !== roomId) throw Error("wrong participant");
    if (data.action === "request") {
      sent.push(data.requestId);
      saved = { id: data.requestId, status: "requested" };
      if (sent.length === 1) throw Error("응답을 확인하지 못했습니다.");
    }
    if (data.action === "withdraw") saved = { id: data.requestId, status: "withdrawn" };
    return { actorId: data.actorId, roomId, provider: "synthetic", request: saved };
  });
  render(<InquiryConversation roomId={roomId} />);
  fireEvent.click(await screen.findByRole("button", { name: "더보기" }));
  fireEvent.click(await screen.findByRole("button", { name: "전화 연결 시험 요청" }));
  expect(await screen.findByText("응답을 확인하지 못했습니다.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "전화 연결 시험 요청" }));
  expect(await screen.findByText("현재 상태 · 요청 대기")).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  fireEvent.click(screen.getByRole("button", { name: "시험 요청 철회" }));
  expect(await screen.findByText("현재 상태 · 철회됨")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "시험 상태 다시 조회" }));
  expect(await screen.findByText("현재 상태 · 철회됨")).toBeVisible();
  expect(mocks.phone.mock.calls.filter(([{ data }]) => data.action === "withdraw")).toHaveLength(1);
  expect(mocks.send).not.toHaveBeenCalled();
});
it("lets a trial counselor withdraw an existing request without offering to originate one", async () => {
  mocks.get.mockResolvedValue(
    page([], { room: { ...room, amCustomer: false, phoneTrialEnabled: true } }),
  );
  const base = { actorId: mocks.actor, roomId, provider: "synthetic" };
  mocks.phone.mockResolvedValue({ ...base, request: { id: roomId, status: "requested" } });
  render(<InquiryConversation roomId={roomId} />);
  fireEvent.click(await screen.findByRole("button", { name: "더보기" }));
  expect(await screen.findByRole("button", { name: "시험 요청 철회" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "전화 연결 시험 요청" })).not.toBeInTheDocument();
});
it("lets the customer edit a 15-minute inquiry before sending it to the chosen counselor", async () => {
  const search = readInquiryInboxSearch({
    counselorId: room.counselorId,
    purpose: "booking_availability",
    chat15Party: 2,
  });
  render(<InquiryConversation roomId={roomId} inboxSearch={search} />);
  const insert = await screen.findByRole("button", { name: "채팅 15분 · 2명 문의 문구 넣기" });
  const body = screen.getByRole("textbox", { name: "문의 메시지" });
  fireEvent.change(body, { target: { value: "작성 중" } });
  expect(insert).toBeDisabled();
  fireEvent.change(body, { target: { value: "" } });
  fireEvent.click(insert);
  expect(body).toHaveValue("채팅 상담 15분을 2명으로 이용할 수 있을까요?");
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("inquiry-send"));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.send.mock.calls[0][0].data).toMatchObject({
    roomId,
    body: "채팅 상담 15분을 2명으로 이용할 수 있을까요?",
  });
});
describe("cancellation from the conversation", () => {
  const first = "40000000-0000-4000-8000-000000000001";
  const second = "40000000-0000-4000-8000-000000000002";
  const linked = [first, second];
  const booking = (id: string) => ({
    id,
    user_id: mocks.actor,
    tarotist_id: room.counselorId,
    booking_date: "2099-05-01",
    booking_time: id === first ? "10:00:00" : "13:00:00",
    price: 10000,
    paid_at: null,
    status: "pending_payment",
  });
  function bookingQuery() {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockResolvedValue({ data: linked.map(booking), error: null }),
      maybeSingle: vi
        .fn()
        .mockResolvedValue({ data: { id: second, status: "cancelled" }, error: null }),
    };
    mocks.from.mockReturnValue(query);
    return query;
  }
  async function enter(amCustomer = true) {
    mocks.get.mockResolvedValue(page([], { room: { ...room, bookingIds: linked, amCustomer } }));
    render(<InquiryConversation roomId={roomId} />);
    const draft = await screen.findByTestId("inquiry-message-input");
    fireEvent.change(draft, { target: { value: "작성하던 문의" } });
    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    return draft;
  }
  it("dismisses without a write and cancels only the chosen booking in the same conversation", async () => {
    const query = bookingQuery();
    const draft = await enter();
    const row = screen.getByTestId(`inquiry-linked-booking-${second}`);
    const button = await within(row).findByRole("button", { name: "예약 취소" });
    const detail = within(row).getByRole("link", { name: "연결된 예약 보기" });
    expect(detail).toHaveAttribute("href", `/booking/${second}?inquiryRoom=${roomId}`);
    expect(query.eq).toHaveBeenCalledWith("user_id", mocks.actor);
    expect(query.eq).toHaveBeenCalledWith("tarotist_id", room.counselorId);
    expect(query.in).toHaveBeenCalledWith("id", linked);
    button.focus();
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "예약 취소 확인" });
    expect(within(dialog).getByText(/2099-05-01 13:00/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(button).toHaveFocus());
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(draft).toHaveValue("작성하던 문의");
    fireEvent.click(button);
    const confirm = await screen.findByRole("dialog", { name: "예약 취소 확인" });
    const submit = within(confirm).getByRole("button", { name: "예약 취소" });
    expect(submit).toBeDisabled();
    fireEvent.click(within(confirm).getByRole("checkbox"));
    mocks.cancel.mockResolvedValue({
      bookingId: second,
      status: "cancelled",
      refundPolicy: "not_paid",
      refundAmount: 0,
    });
    query.in.mockResolvedValue({
      data: [booking(first), { ...booking(second), status: "cancelled" }],
      error: null,
    });
    fireEvent.click(submit);
    const success = await screen.findByRole("dialog", { name: "예약 취소 완료" });
    fireEvent.click(within(success).getByRole("button", { name: "확인" }));
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
      data: { bookingId: second, expectedActorId: mocks.actor },
    });
    expect(within(row).queryByRole("button", { name: "예약 취소" })).not.toBeInTheDocument();
    await waitFor(() => expect(detail).toHaveFocus());
    expect(
      within(screen.getByTestId(`inquiry-linked-booking-${first}`)).getByRole("button", {
        name: "예약 취소",
      }),
    ).toBeEnabled();
    expect(draft).toHaveValue("작성하던 문의");
  });
  it("keeps a selected teacher and separates live deposit cancellation from a scheduled booking", async () => {
    const query = bookingQuery();
    query.in.mockResolvedValue({
      data: [
        { ...booking(first), is_instant: true, payment_environment: "live" },
        { ...booking(second), status: "confirmed", payment_environment: "live" },
      ],
      error: null,
    });
    await enter();
    const live = within(screen.getByTestId("inquiry-linked-booking-" + first));
    expect(await live.findByRole("link", { name: "입금 안내 · 미입금 취소" })).toHaveAttribute(
      "href",
      "/instant",
    );
    expect(live.queryByRole("button", { name: "예약 취소" })).toBeNull();
    expect(screen.getByRole("link", { name: "상담 채팅방" })).toHaveAttribute(
      "href",
      "/consult-room/" + second,
    );
    expect(screen.getByRole("link", { name: "실시간 접수 확인" })).toHaveAttribute(
      "href",
      "/instant?counselorId=" + room.counselorId,
    );
    expect(screen.getByRole("link", { name: "이 선생님 예약하기" })).toHaveAttribute(
      "href",
      "/consult?tarotistId=" + room.counselorId,
    );
  });
  it("retains detail links for the counselor without requesting customer cancellation actions", async () => {
    await enter(false);
    expect(screen.getAllByRole("link", { name: "연결된 예약 보기" })).toHaveLength(2);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "예약 취소" })).not.toBeInTheDocument();
  });
  it("recovers from a failed lookup and omits unavailable or non-owned cancellation actions", async () => {
    const query = bookingQuery();
    query.in.mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    query.in.mockResolvedValue({
      data: [
        { ...booking(first), user_id: "other" },
        { ...booking(second), status: "completed" },
      ],
      error: null,
    });
    const draft = await enter();
    const list = screen.getByRole("region", { name: "연결된 예약" });
    await within(list).findByRole("alert");
    expect(within(list).queryByRole("button", { name: "예약 취소" })).not.toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "다시 시도" }));
    await within(list).findByText(/상담 완료/);
    expect(within(list).queryByText(/10:00/)).not.toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "예약 취소" })).not.toBeInTheDocument();
    expect(draft).toHaveValue("작성하던 문의");
  });
});
async function requestRestriction(reason = "새 메시지 수신을 중지합니다") {
  fireEvent.change(await openRestriction(), { target: { value: reason } });
  const action = screen.getByRole("button", { name: "상대 메시지 제한" });
  action.focus();
  fireEvent.click(action);
  await screen.findByRole("alertdialog");
}
describe("incoming restriction confirmation and recovery", () => {
  it("cancels without a write and preserves the reason, then confirms one desired-state CAS", async () => {
    mocks.restrict.mockImplementation(async () => {
      mocks.restriction.mockResolvedValue({
        actorId: mocks.actor,
        restricted: true,
        reason: "",
        revision: 1,
      });
      return { actorId: mocks.actor, revision: 1 };
    });
    render(<InquiryConversation roomId={roomId} />);
    await requestRestriction();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(mocks.restrict).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "상대 메시지 제한" })).toHaveFocus(),
    );
    expect(screen.getByLabelText("제한 또는 해제 사유")).toHaveValue("새 메시지 수신을 중지합니다");
    fireEvent.click(screen.getByRole("button", { name: "상대 메시지 제한" }));
    fireEvent.click(screen.getByRole("button", { name: "제한하기" }));
    await screen.findByText("수신을 제한했어요.");
    expect(mocks.restrict).toHaveBeenCalledExactlyOnceWith({
      data: { roomId, restricted: true, reason: "새 메시지 수신을 중지합니다", revision: 0 },
    });
    await waitFor(() =>
      expect(screen.getByTestId("inquiry-restriction-status")).toHaveTextContent("사용 중"),
    );
    expect(screen.getByLabelText("제한 또는 해제 사유")).toHaveValue("");
    expect(screen.getByTestId("inquiry-message-input")).not.toBeDisabled();
  });
  it("distinguishes a saved ACK from a failed follow-up read without repeating the write", async () => {
    mocks.restrict.mockImplementation(async () => {
      mocks.restriction.mockRejectedValue(new Error("현재 상태 조회 실패"));
      return { actorId: mocks.actor, revision: 1 };
    });
    render(<InquiryConversation roomId={roomId} />);
    await requestRestriction();
    fireEvent.click(screen.getByRole("button", { name: "제한하기" }));
    await screen.findByText("변경은 저장됐어요. 현재 상태를 다시 불러와 주세요.");
    expect(screen.getByTestId("inquiry-restriction-notice")).toHaveTextContent(
      "수신을 제한했어요.",
    );
    expect(screen.queryByTestId("inquiry-restriction-status")).toBeNull();
    mocks.restriction.mockResolvedValue({
      actorId: mocks.actor,
      restricted: true,
      reason: "",
      revision: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() =>
      expect(screen.getByTestId("inquiry-restriction-status")).toHaveTextContent("사용 중"),
    );
    expect(mocks.restrict).toHaveBeenCalledTimes(1);
  });
  it("releases only my restriction while a peer or administrator still prevents my sends", async () => {
    mocks.get.mockResolvedValue(
      page([message(1, "보존된 이전 대화")], {
        room: { ...room, peerRestrictedByMe: true, canSend: false, lastSeq: 1 },
      }),
    );
    mocks.restriction.mockResolvedValue({
      actorId: mocks.actor,
      restricted: true,
      reason: "",
      revision: 4,
    });
    mocks.restrict.mockImplementation(async () => {
      mocks.restriction.mockResolvedValue({
        actorId: mocks.actor,
        restricted: false,
        reason: "",
        revision: 5,
      });
      mocks.get.mockResolvedValue(
        page([message(1, "보존된 이전 대화")], {
          room: { ...room, peerRestrictedByMe: false, canSend: false, lastSeq: 1 },
        }),
      );
      return { actorId: mocks.actor, revision: 5 };
    });
    render(<InquiryConversation roomId={roomId} />);
    fireEvent.change(await openRestriction(), { target: { value: "내 제한만 해제합니다" } });
    fireEvent.click(screen.getByRole("button", { name: "내가 설정한 제한 해제" }));
    fireEvent.click(screen.getByRole("button", { name: "해제하기" }));
    await screen.findByText("내 수신 제한을 해제했어요.");
    await waitFor(() =>
      expect(screen.getByTestId("inquiry-restriction-status")).toHaveTextContent("사용 안 함"),
    );
    expect(mocks.restrict).toHaveBeenCalledExactlyOnceWith({
      data: { roomId, restricted: false, reason: "내 제한만 해제합니다", revision: 4 },
    });
    expect(screen.getByTestId("inquiry-message-input")).toBeDisabled();
    expect(screen.getByText("보존된 이전 대화")).toBeVisible();
  });
  it("reads after an unknown result and never automatically toggles the committed restriction", async () => {
    let resolveRead!: (value: unknown) => void;
    mocks.restrict.mockImplementation(async () => {
      mocks.restriction.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      );
      throw new Error("응답을 받지 못했어요.");
    });
    render(<InquiryConversation roomId={roomId} />);
    await requestRestriction();
    fireEvent.click(screen.getByRole("button", { name: "제한하기" }));
    await screen.findByText("현재 제한 상태를 다시 확인해 주세요.");
    await waitFor(() => expect(resolveRead).toBeTypeOf("function"));
    expect(screen.queryByRole("button", { name: "상대 메시지 제한" })).toBeNull();
    await act(async () =>
      resolveRead({ actorId: mocks.actor, restricted: true, reason: "", revision: 1 }),
    );
    expect(await screen.findByRole("button", { name: "내가 설정한 제한 해제" })).toBeEnabled();
    expect(mocks.restrict).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("제한 또는 해제 사유")).toHaveValue("새 메시지 수신을 중지합니다");
    expect(screen.queryByTestId("inquiry-restriction-notice")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "내가 설정한 제한 해제" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("내 수신 제한을 해제할까요?");
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(mocks.restrict).toHaveBeenCalledTimes(1);
  });
  it("keeps an unknown result locked when reads fail and allows only a read retry", async () => {
    mocks.restrict.mockImplementation(async () => {
      mocks.restriction.mockRejectedValue(new Error("연결을 확인해 주세요."));
      throw new Error("응답을 받지 못했어요.");
    });
    render(<InquiryConversation roomId={roomId} />);
    await requestRestriction();
    fireEvent.click(screen.getByRole("button", { name: "제한하기" }));
    await screen.findByText("현재 제한 상태를 확인하지 못했어요. 다시 불러와 주세요.");
    expect(screen.queryByRole("button", { name: "상대 메시지 제한" })).toBeNull();
    expect(screen.queryByRole("button", { name: "내가 설정한 제한 해제" })).toBeNull();
    mocks.restriction.mockResolvedValue({
      actorId: mocks.actor,
      restricted: false,
      reason: "",
      revision: 0,
    });
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "상대 메시지 제한" })).toBeEnabled(),
    );
    expect(mocks.restrict).toHaveBeenCalledTimes(1);
  });
  it("does not submit an open confirmation after another window changes its revision", async () => {
    render(<InquiryConversation roomId={roomId} />);
    await requestRestriction();
    mocks.restriction.mockResolvedValue({
      actorId: mocks.actor,
      restricted: true,
      reason: "",
      revision: 1,
    });
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.getByRole("button", { name: "제한하기" })).toBeDisabled());
    await waitFor(() =>
      expect(screen.getByTestId("inquiry-restriction-status")).toHaveTextContent("사용 중"),
    );
    expect(screen.getByRole("button", { name: "제한하기" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "제한하기" }));
    expect(mocks.restrict).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
  });
  it("rejects a missing state rather than displaying use-off or allowing a change", async () => {
    mocks.restriction.mockResolvedValue({ actorId: mocks.actor, revision: 0 });
    render(<InquiryConversation roomId={roomId} />);
    await screen.findByTestId("inquiry-message-input");
    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    fireEvent.click(screen.getByText("메시지 수신 제한", { selector: "summary" }));
    await screen.findByText("현재 제한 상태를 확인하지 못했어요. 다시 불러와 주세요.");
    expect(screen.queryByTestId("inquiry-restriction-status")).toBeNull();
    expect(screen.queryByLabelText("제한 또는 해제 사유")).toBeNull();
    expect(mocks.restrict).not.toHaveBeenCalled();
  });
  it("discards an old account mutation result and its private reason after account change", async () => {
    const original = mocks.actor;
    let finish!: (value: unknown) => void;
    mocks.restrict.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<InquiryConversation roomId={roomId} />);
    await requestRestriction("이전 계정의 제한 사유");
    fireEvent.click(screen.getByRole("button", { name: "제한하기" }));
    await waitFor(() => expect(mocks.restrict).toHaveBeenCalledTimes(1));
    mocks.actor = "10000000-0000-4000-8000-000000000002";
    mocks.get.mockResolvedValue(page([]));
    mocks.restriction.mockResolvedValue({
      actorId: mocks.actor,
      restricted: false,
      reason: "",
      revision: 0,
    });
    view.rerender(<InquiryConversation roomId={roomId} />);
    expect(await openRestriction()).toHaveValue("");
    await act(async () => finish({ actorId: original, revision: 1 }));
    expect(screen.getByLabelText("제한 또는 해제 사유")).toHaveValue("");
    expect(screen.queryByTestId("inquiry-restriction-notice")).toBeNull();
    expect(screen.queryByText("이전 계정의 제한 사유")).toBeNull();
  });
});
describe("general inquiry UI lifecycle", () => {
  it("retains the filtered inbox and quote panel through room login or account retry", () => {
    mocks.actor = "";
    const props = {
      roomId,
      inboxSearch: readInquiryInboxSearch({
        query: "재 문의",
        page: 3,
        status: "confirmed",
        position: 180,
      }),
      openCounselorQuotes: true,
    };
    const view = render(<InquiryConversation {...props} />);
    const login = new URL(
      screen.getByRole("link", { name: "로그인" }).getAttribute("href")!,
      "http://localhost",
    );
    const target = new URL(login.searchParams.get("redirectTo")!, login);
    expect(target.pathname).toBe("/messages/" + roomId);
    expect(Object.fromEntries(target.searchParams)).toEqual({
      query: "재 문의",
      page: "3",
      status: "confirmed",
      position: "180",
      quoteView: "1",
    });
    mocks.authError = "연결 오류";
    view.rerender(<InquiryConversation {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(mocks.retry).toHaveBeenCalledTimes(1);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("CHAT-UI-INBOX-RETURN: preserves validated list conditions and position in the back link", async () => {
    render(
      <InquiryConversation
        roomId={roomId}
        inboxSearch={{ query: "합성 상대", status: "confirmed", page: 2, position: 628 }}
      />,
    );
    const link = await screen.findByRole("link", { name: "대화 목록으로 돌아가기" });
    const url = new URL(link.getAttribute("href")!, "https://local.invalid");
    expect(url.pathname).toBe("/messages");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: "합성 상대",
      status: "confirmed",
      page: "2",
      position: "628",
    });
    expect(await screen.findByTestId("inquiry-message-input")).toBeVisible();
  });
  it("CHAT-UI-COMPOSER: blocks repeated submissions while pending and keeps a failed draft", async () => {
    let reject!: (cause: Error) => void;
    mocks.send.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    render(<ConversationSession actorId={mocks.actor} roomId={roomId} />);
    const input = await screen.findByTestId("inquiry-message-input");
    fireEvent.change(input, { target: { value: "중복 없이 보내기" } });
    const form = input.closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("inquiry-send")).toBeDisabled();
    expect(input).toBeDisabled();
    await act(async () => reject(new Error("연결이 끊겼어요.")));
    expect(input).toHaveValue("중복 없이 보내기");
    expect(input).not.toBeDisabled();
    expect(screen.getByTestId("inquiry-send")).toHaveTextContent("다시 보내기");
  });
  it.each([true, false])(
    "긴 문의를 잘라 보내지 않고 수정 후 한 번만 전송한다 (손님 %s)",
    async (amCustomer) => {
      const user = userEvent.setup();
      mocks.get.mockResolvedValue(page([], { room: { ...room, amCustomer } }));
      render(<InquiryConversation roomId={roomId} />);
      const input = await screen.findByRole("textbox", { name: "문의 메시지" });
      const allowed = "가".repeat(4000);
      await user.click(input);
      await user.paste(allowed + "끝");
      expect(input).toHaveValue(allowed + "끝");
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAccessibleDescription(/1자 초과/);
      expect(screen.getByTestId("inquiry-send")).toBeDisabled();
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.submit(input.closest("form")!);
      expect(mocks.send).not.toHaveBeenCalled();
      await user.keyboard("{Backspace}");
      expect(input).toHaveValue(allowed);
      expect(input).toHaveAttribute("aria-invalid", "false");
      expect(screen.getByTestId("inquiry-send")).toBeEnabled();
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(input).toHaveValue(""));
      expect(mocks.send).toHaveBeenCalledTimes(1);
      expect(mocks.send.mock.calls[0][0].data.body).toBe(allowed);
    },
  );
  it("CHAT-UI-ACCOUNT-DRAFT: clears private drafts on account switch and ignores the old send result", async () => {
    const original = mocks.actor;
    let finish!: (value: unknown) => void;
    mocks.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<InquiryConversation roomId={roomId} />);
    await screen.findByTestId("inquiry-message-input");
    fireEvent.change(screen.getByTestId("inquiry-message-input"), {
      target: { value: "이전 계정 초안" },
    });
    fireEvent.click(screen.getByTestId("inquiry-send"));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    mocks.actor = "10000000-0000-4000-8000-000000000002";
    mocks.get.mockResolvedValue(page([]));
    view.rerender(<InquiryConversation roomId={roomId} />);
    const input = await screen.findByTestId("inquiry-message-input");
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "새 계정 초안" } });
    await act(async () => finish({ actorId: original, seq: 1, duplicate: false }));
    expect(input).toHaveValue("새 계정 초안");
    expect(screen.queryByText("이전 계정 초안")).toBeNull();
  });
  it("CHAT-UI-READ-POSITION: incoming messages while reading history remain unread until latest is chosen", async () => {
    mocks.get.mockResolvedValueOnce(page([message(1), message(2), message(3)]));
    render(<ConversationSession actorId={mocks.actor} roomId={roomId} />);
    await screen.findByText("3", { selector: '[data-testid="inquiry-message-body"]' });
    await waitFor(() =>
      expect(mocks.mark).toHaveBeenCalledWith({ data: { roomId, throughSeq: 3 } }),
    );
    const scroll = screen.getByTestId("inquiry-scroll");
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 300 });
    scroll.scrollTop = 100;
    fireEvent.scroll(scroll);
    mocks.get.mockResolvedValueOnce(page([message(4)]));
    await waitFor(() => expect(mocks.channels).toHaveLength(1));
    act(() => mocks.channels[0].change());
    await screen.findByText("4", { selector: '[data-testid="inquiry-message-body"]' });
    expect(scroll.scrollTop).toBe(100);
    expect(screen.getByTestId("inquiry-jump-latest")).toHaveTextContent("새 메시지 1개");
    expect(mocks.mark.mock.calls.some(([request]) => request.data.throughSeq === 4)).toBe(false);
    fireEvent.click(screen.getByTestId("inquiry-jump-latest"));
    await waitFor(() =>
      expect(mocks.mark).toHaveBeenLastCalledWith({ data: { roomId, throughSeq: 4 } }),
    );
    expect(scroll.scrollTop).toBe(900);
  });
  it("CHAT-UI-RETRY: preserves input, reuses UUID after failed send, clears only on confirmed save", async () => {
    mocks.send.mockRejectedValueOnce(new Error("전송 실패"));
    render(<ConversationSession actorId={mocks.actor} roomId={roomId} />);
    await screen.findByTestId("inquiry-message-input");
    fireEvent.change(screen.getByTestId("inquiry-message-input"), {
      target: { value: "합성 문의" },
    });
    fireEvent.click(screen.getByTestId("inquiry-send"));
    await screen.findByText("전송 실패");
    expect(screen.getByTestId("inquiry-message-input")).toHaveAccessibleDescription(/전송 실패/);
    expect(screen.getByTestId("inquiry-message-input")).toHaveValue("합성 문의");
    const first = mocks.send.mock.calls[0][0].data.requestId;
    fireEvent.click(screen.getByTestId("inquiry-send"));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(mocks.send.mock.calls[1][0].data.requestId).toBe(first);
    await waitFor(() => expect(screen.getByTestId("inquiry-message-input")).toHaveValue(""));
    expect(JSON.stringify(sessionStorage)).not.toContain("합성 문의");
  });
  it("CHAT-UI-RESTRICTED: keeps history and customer support path while blocking sends", async () => {
    mocks.get.mockResolvedValue(
      page([message(1, "보존된 문의")], { room: { ...room, lastSeq: 1, canSend: false } }),
    );
    render(<ConversationSession actorId={mocks.actor} roomId={roomId} />);
    await screen.findByText("보존된 문의");
    expect(screen.getByTestId("inquiry-message-input")).toBeDisabled();
    expect(screen.getByTestId("inquiry-send")).toBeDisabled();
    expect(screen.getByText(/예약·취소·정산 관련 도움은 고객센터/)).toBeInTheDocument();
  });
  it("CHAT-UI-GAPFILL: reconnect invalidation fetches missing pages in order and acknowledges only returned sequence", async () => {
    mocks.get.mockResolvedValueOnce(page([message(1)]));
    render(<ConversationSession actorId={mocks.actor} roomId={roomId} />);
    await screen.findByText("1", { selector: '[data-testid="inquiry-message-body"]' });
    await waitFor(() => expect(mocks.channels.length).toBe(1));
    await waitFor(() =>
      expect(mocks.mark).toHaveBeenCalledWith({ data: { roomId, throughSeq: 1 } }),
    );
    mocks.get
      .mockResolvedValueOnce(page([message(2)], { hasMore: true }))
      .mockResolvedValueOnce(page([message(3)]));
    act(() => mocks.channels[0].status("SUBSCRIBED"));
    await screen.findByText("3", { selector: '[data-testid="inquiry-message-body"]' });
    expect(mocks.get.mock.calls.some(([request]) => request.data.afterSeq === 1)).toBe(true);
    expect(mocks.get.mock.calls.some(([request]) => request.data.afterSeq === 2)).toBe(true);
    expect(screen.getAllByTestId("inquiry-message-body").map((el) => el.textContent)).toEqual([
      "1",
      "2",
      "3",
    ]);
    await waitFor(() =>
      expect(mocks.mark).toHaveBeenLastCalledWith({ data: { roomId, throughSeq: 3 } }),
    );
  });
  it("CHAT-UI-ACCOUNT: removes subscriptions, masks old messages and ignores a delayed response across account switches", async () => {
    let late!: (value: InquiryPage) => void;
    const originalActor = mocks.actor;
    mocks.get.mockResolvedValueOnce(page([message(1, "이전 계정 비공개")])).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    function Probe({ actor }: { actor: string }) {
      const value = useInquiryTimeline(actor, roomId);
      return (
        <div>
          {value.messages.map((m) => (
            <p key={m.seq}>{m.body}</p>
          ))}
        </div>
      );
    }
    const view = render(<Probe actor={originalActor} />);
    await screen.findByText("이전 계정 비공개");
    await waitFor(() => expect(mocks.channels.length).toBe(1));
    act(() => mocks.channels[0].change());
    await waitFor(() => expect(typeof late).toBe("function"));
    mocks.actor = "10000000-0000-4000-8000-000000000002";
    mocks.get.mockResolvedValue(page([]));
    view.rerender(<Probe actor={mocks.actor} />);
    expect(screen.queryByText("이전 계정 비공개")).toBeNull();
    await waitFor(() => expect(mocks.remove).toHaveBeenCalled());
    await act(async () => late(page([message(2, "늦은 이전 응답")], { actorId: originalActor })));
    expect(screen.queryByText("늦은 이전 응답")).toBeNull();
    const count = mocks.get.mock.calls.length;
    act(() => mocks.channels[0].change());
    expect(mocks.get.mock.calls.length).toBe(count);
  });
});

describe("문의 메신저", () => {
  it.each([true, false])(
    "양쪽에서 발신자 기준 말풍선, 자정 구분선, 최초 미읽음과 읽음 표시를 유지한다 (%s)",
    async (amCustomer) => {
      const messages = [
        { ...message(1, "지난 대화"), createdAt: "2026-10-27T14:59:00Z", mine: true },
        { ...message(2, "예약 가능할까요?"), createdAt: "2026-10-27T15:00:00Z" },
        { ...message(3, "토요일 오후요"), createdAt: "2026-10-27T15:00:23Z" },
        { ...message(4, "확인할게요"), createdAt: "2026-10-27T15:01:00Z", mine: true },
      ];
      const first = { ...room, amCustomer, lastSeq: 4, readSeq: 1, peerReadSeq: 1, unreadCount: 2 };
      mocks.get.mockResolvedValueOnce(page(messages, { room: first }));
      render(<InquiryConversation roomId={roomId} />);
      await screen.findByText("여기부터 새 메시지");
      const bubbles = screen.getAllByTestId("inquiry-message");
      expect(bubbles.map((item) => item.dataset.inquirySide)).toEqual([
        "mine",
        "peer",
        "peer",
        "mine",
      ]);
      expect(within(bubbles[0]).getByText(/10월 27일/)).toBeVisible();
      expect(within(bubbles[1]).getByText(/10월 28일/)).toBeVisible();
      expect(within(bubbles[2]).queryByText(/10월 28일/)).toBeNull();
      expect(within(bubbles[0]).getByText("읽음")).toBeVisible();
      expect(within(bubbles[3]).getByText("미읽음")).toBeVisible();
      expect(screen.getAllByTitle("메시지 신고")).toHaveLength(2);
      await waitFor(() => expect(mocks.channels).toHaveLength(1));
      mocks.get.mockResolvedValueOnce(
        page([], { room: { ...first, peerReadSeq: 4, readSeq: 4, unreadCount: 0 } }),
      );
      act(() => mocks.channels[0].change());
      await waitFor(() => expect(within(bubbles[3]).getByText("읽음")).toBeVisible());
      expect(screen.getByText("여기부터 새 메시지")).toBeVisible();
    },
  );
  it("한글 입력 중 Enter와 Shift+Enter는 보내지 않고 일반 Enter만 전송한다", async () => {
    render(<InquiryConversation roomId={roomId} />);
    const input = await screen.findByTestId("inquiry-message-input");
    fireEvent.change(input, { target: { value: "문의할게요" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    expect(mocks.send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send.mock.calls[0][0].data).toMatchObject({
      expectedActorId: mocks.actor,
      roomId,
      body: "문의할게요",
    });
    await waitFor(() => expect(input).toHaveValue(""));
  });
  it("휴대폰 Enter로 전송하지 않고 안전한 오류 안내와 초안을 유지한다", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    mocks.send.mockRejectedValueOnce(new Error("서버 내부 메모: 010 비공개"));
    render(<InquiryConversation roomId={roomId} />);
    const input = await screen.findByTestId("inquiry-message-input");
    fireEvent.change(input, { target: { value: "첫 줄\n둘째 줄" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("inquiry-send"));
    await screen.findByText("다시 보내기");
    expect(input).toHaveValue("첫 줄\n둘째 줄");
    expect(screen.queryByText(/비공개/)).toBeNull();
    fireEvent.change(input, { target: { value: "바뀐 문의" } });
    expect(screen.getByTestId("inquiry-send")).toHaveTextContent("보내기");
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("실시간 연결 실패 시 보이는 문의방의 누락 메시지만 주기적으로 보충하고 종료 시 해제한다", async () => {
    mocks.get.mockResolvedValueOnce(page([message(1)]));
    const view = render(<InquiryConversation roomId={roomId} />);
    await waitFor(() => expect(mocks.channels).toHaveLength(1));
    await screen.findByTestId("inquiry-message-input");
    vi.useFakeTimers();
    try {
      mocks.get.mockResolvedValueOnce(page([message(2, "보충된 메시지")]));
      act(() => mocks.channels[0].status("CHANNEL_ERROR"));
      expect(screen.getByTestId("inquiry-connection")).toHaveTextContent("재연결 중");
      await act(async () => vi.advanceTimersByTimeAsync(4000));
      expect(mocks.get).toHaveBeenLastCalledWith({
        data: { roomId, afterSeq: 1, beforeSeq: null },
      });
      expect(screen.getByText("보충된 메시지")).toBeVisible();
      view.unmount();
      const calls = mocks.get.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(16000));
      expect(mocks.get).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
    }
  });
});
