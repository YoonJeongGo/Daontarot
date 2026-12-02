import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InquiryInboxRooms, InquiryInboxRoom } from "@/lib/inquiry-chat";
import { readInquiryInboxSearch, type InquiryInboxSearch } from "@/lib/inquiry-inbox-state";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  navigate: vi.fn(),
  refresh: (() => {}) as () => void,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  Link: ({
    to,
    params,
    search,
    children,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    children: ReactNode;
  }) => {
    const path = Object.entries(params ?? {}).reduce(
      (value, [key, part]) => value.replace("$" + key, part),
      to,
    );
    return (
      <a
        href={
          path +
          (search
            ? "?" +
              new URLSearchParams(
                Object.entries(search)
                  .filter(([, value]) => value != null)
                  .map(([key, value]) => [key, String(value)]),
              )
            : "")
        }
        {...rest}
      >
        {children}
      </a>
    );
  },
}));
vi.mock("@/lib/inquiry-chat.functions", () => ({ listInquiryRoomsByStatusFn: mocks.list }));
vi.mock("@/lib/use-inquiry-chat", () => ({
  useInquiryEvents: (_actor: string, _room: null, callback: () => void) => {
    mocks.refresh = callback;
    return "connected";
  },
}));
import { InquiryInboxList } from "./inquiry-inbox";
const actor = "10000000-0000-4000-8000-000000000001";
const room: InquiryInboxRoom = {
  id: "30000000-0000-4000-8000-000000000001",
  counselorId: "20000000-0000-4000-8000-000000000001",
  peerLabel: "합성 상담사",
  amCustomer: true,
  lastSeq: 4,
  updatedAt: "2026-10-29T00:00:00Z",
  lastMessagePreview: "기존 대화 보존",
  readSeq: 1,
  peerReadSeq: 4,
  unreadCount: 3,
  canSend: true,
  peerRestrictedByMe: false,
  bookingIds: ["40000000-0000-4000-8000-000000000001"],
  inboxStatus: "confirmed",
  representativeBooking: {
    id: "40000000-0000-4000-8000-000000000001",
    status: "confirmed",
    scheduledAt: "2026-11-01T02:30:00Z",
  },
};
const response = (patch: Partial<InquiryInboxRooms> = {}): InquiryInboxRooms => ({
  actorId: actor,
  items: [room],
  counts: { all: 43, inquiry: 11, pending: 7, confirmed: 21, completed: 3, cancelled: 1 },
  total: 43,
  page: 1,
  size: 20,
  ...patch,
});
function Controlled({ initial = {} }: { initial?: Record<string, unknown> }) {
  const [state, setState] = useState(readInquiryInboxSearch(initial));
  return <InquiryInboxList actorId={actor} state={state} onStateChange={setState} />;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockImplementation(({ data }) => Promise.resolve(response({ page: data.page })));
  vi.stubGlobal("scrollTo", vi.fn());
});
describe("status inquiry inbox", () => {
  it("shows only my incoming restriction separately from peer or administrator send restrictions", async () => {
    mocks.list.mockResolvedValue(
      response({
        items: [
          { ...room, peerRestrictedByMe: true, canSend: true },
          {
            ...room,
            id: "30000000-0000-4000-8000-000000000002",
            peerLabel: "상대방 제한",
            peerRestrictedByMe: false,
            canSend: false,
          },
          {
            ...room,
            id: "30000000-0000-4000-8000-000000000003",
            peerLabel: "동시 제한",
            peerRestrictedByMe: true,
            canSend: false,
          },
        ],
      }),
    );
    render(<Controlled />);
    await screen.findAllByTestId("inquiry-room-row");
    const rows = screen.getAllByTestId("inquiry-room-row");
    expect(rows[0]).toHaveTextContent("수신 제한 중");
    expect(rows[0]).not.toHaveTextContent("전송 제한 중");
    expect(rows[1]).not.toHaveTextContent("수신 제한 중");
    expect(rows[1]).toHaveTextContent("전송 제한 중");
    expect(rows[2]).toHaveTextContent("수신 제한 중");
    expect(rows[2]).toHaveTextContent("전송 제한 중");
    expect(screen.getByTestId("inquiry-count-all")).toHaveTextContent("43개");
  });
  it("never treats a missing incoming-restriction field as confirmed unrestricted", async () => {
    const incomplete = { ...room } as Partial<InquiryInboxRoom>;
    delete incomplete.peerRestrictedByMe;
    mocks.list.mockResolvedValue(response({ items: [incomplete as InquiryInboxRoom] }));
    render(<Controlled />);
    expect(await screen.findByTestId("inquiry-restriction-unknown")).toHaveTextContent(
      "수신 제한 확인 불가",
    );
    expect(screen.queryByTestId("inquiry-own-restriction")).toBeNull();
  });
  it("refreshes my restriction without resetting search, paging, unread, or scroll", async () => {
    render(<Controlled initial={{ query: "합성", status: "confirmed", page: 2, position: 628 }} />);
    await screen.findByTestId("inquiry-room-row");
    await waitFor(() =>
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 628, left: 0, behavior: "instant" }),
    );
    vi.mocked(window.scrollTo).mockClear();
    mocks.list.mockResolvedValue(
      response({ page: 2, items: [{ ...room, peerRestrictedByMe: true }] }),
    );
    act(() => mocks.refresh());
    await screen.findByTestId("inquiry-own-restriction");
    expect(mocks.list).toHaveBeenLastCalledWith({
      data: { query: "합성", status: "confirmed", page: 2 },
    });
    expect(screen.getByText("미읽음 메시지 3개")).toBeVisible();
    expect(screen.getByText("기존 대화 보존")).toBeVisible();
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
  it("shows full search-result room counts separately from unread messages and a currently permitted booking link", async () => {
    render(<Controlled />);
    await screen.findByTestId("inquiry-room-row");
    expect(screen.getByTestId("inquiry-count-all")).toHaveTextContent("43개");
    expect(screen.getByTestId("inquiry-count-confirmed")).toHaveTextContent("21개");
    expect(screen.getByText("미읽음 메시지 3개")).toBeVisible();
    expect(screen.getAllByTestId("inquiry-room-card")).toHaveLength(1);
    expect(screen.getByTestId("inquiry-representative-booking")).toHaveAttribute(
      "href",
      "/booking/" + room.representativeBooking!.id,
    );
    expect(
      screen
        .getByTestId("inquiry-representative-booking")
        .closest("a")
        ?.parentElement?.closest("a"),
    ).toBeNull();
    expect(screen.getByTestId("inquiry-page-position")).toHaveTextContent("1 / 3");
  });
  it("resets paging on submitted search and status, then requests the next actual page", async () => {
    render(<Controlled initial={{ page: 3, position: 700 }} />);
    await screen.findByTestId("inquiry-room-row");
    fireEvent.change(screen.getByRole("textbox", { name: "대화 상대" }), {
      target: { value: " 새 상대 " },
    });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith({
        data: { query: "새 상대", status: "all", page: 1 },
      }),
    );
    fireEvent.click(screen.getByTestId("inquiry-status-pending"));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith({
        data: { query: "새 상대", status: "pending", page: 1 },
      }),
    );
    fireEvent.click(await screen.findByTestId("inquiry-page-next"));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith({
        data: { query: "새 상대", status: "pending", page: 2 },
      }),
    );
  });
  it("carries list conditions and scroll position into the room without replacing the chat UI", async () => {
    Object.defineProperty(window, "scrollY", { configurable: true, value: 628 });
    render(<Controlled initial={{ query: "합성", status: "confirmed", page: 2 }} />);
    fireEvent.click(await screen.findByTestId("inquiry-room-row"));
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/messages/$roomId",
        params: { roomId: room.id },
        search: expect.objectContaining({
          query: "합성",
          status: "confirmed",
          page: 2,
          position: 628,
        }),
      }),
    );
  });
  it("replaces an emptied last page with the server's clamped page", async () => {
    const change = vi.fn();
    mocks.list.mockResolvedValue(response({ page: 1, total: 1 }));
    render(
      <InquiryInboxList
        actorId={actor}
        state={readInquiryInboxSearch({ page: 3 })}
        onStateChange={change}
      />,
    );
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith(expect.objectContaining({ page: 1, position: 0 }), true),
    );
  });
  it("refreshes status and counts after an invalidation while preserving the mounted list", async () => {
    render(<Controlled />);
    await screen.findByTestId("inquiry-room-row");
    mocks.list.mockResolvedValue(
      response({
        items: [{ ...room, inboxStatus: "cancelled", representativeBooking: null }],
        counts: { all: 43, inquiry: 11, pending: 7, confirmed: 20, completed: 3, cancelled: 2 },
      }),
    );
    act(() => mocks.refresh());
    await waitFor(() =>
      expect(screen.getByTestId("inquiry-count-cancelled")).toHaveTextContent("2개"),
    );
    expect(screen.getByText("기존 대화 보존")).toBeVisible();
    expect(screen.queryByTestId("inquiry-representative-booking")).toBeNull();
  });
  it("masks prior account rows and discards a delayed response after account switching", async () => {
    let late!: (value: InquiryInboxRooms) => void;
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    const state: InquiryInboxSearch = readInquiryInboxSearch({});
    const view = render(<InquiryInboxList actorId={actor} state={state} onStateChange={vi.fn()} />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
    const other = "10000000-0000-4000-8000-000000000002";
    mocks.list.mockResolvedValue(
      response({
        actorId: other,
        items: [],
        total: 0,
        counts: { all: 0, inquiry: 0, pending: 0, confirmed: 0, completed: 0, cancelled: 0 },
      }),
    );
    view.rerender(<InquiryInboxList actorId={other} state={state} onStateChange={vi.fn()} />);
    await screen.findByText("조건에 맞는 대화가 없어요.");
    await act(async () => late(response()));
    expect(screen.queryByText("합성 상담사")).toBeNull();
    expect(screen.getByTestId("inquiry-count-all")).toHaveTextContent("0개");
  });
  it("clears personal rows and counts after a refresh fails, then permits a guarded retry", async () => {
    render(<Controlled />);
    await screen.findByTestId("inquiry-room-row");
    mocks.list.mockRejectedValueOnce(new Error("expired server token details"));
    act(() => mocks.refresh());
    await screen.findByRole("alert");
    expect(screen.queryByText("합성 상담사")).toBeNull();
    expect(screen.getByTestId("inquiry-count-all")).toHaveTextContent("—");
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByTestId("inquiry-room-row");
  });
  it("restores the requested scroll position once and does not jump again on realtime refresh", async () => {
    render(<Controlled initial={{ position: 628 }} />);
    await waitFor(() =>
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 628, left: 0, behavior: "instant" }),
    );
    vi.mocked(window.scrollTo).mockClear();
    mocks.list.mockResolvedValue(
      response({
        counts: { all: 44, inquiry: 12, pending: 7, confirmed: 21, completed: 3, cancelled: 1 },
      }),
    );
    act(() => mocks.refresh());
    await waitFor(() => expect(screen.getByTestId("inquiry-count-all")).toHaveTextContent("44개"));
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
  it("does not let a late response restore a previous status filter", async () => {
    let late!: (value: InquiryInboxRooms) => void;
    render(<Controlled />);
    await screen.findByTestId("inquiry-room-row");
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    act(() => mocks.refresh());
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    mocks.list.mockResolvedValue(response({ items: [], total: 0 }));
    fireEvent.click(screen.getByTestId("inquiry-status-cancelled"));
    await screen.findByText("조건에 맞는 대화가 없어요.");
    await act(async () => late(response()));
    expect(screen.queryByText("합성 상담사")).toBeNull();
    expect(screen.getByTestId("inquiry-status-cancelled")).toHaveAttribute("aria-pressed", "true");
  });
});
