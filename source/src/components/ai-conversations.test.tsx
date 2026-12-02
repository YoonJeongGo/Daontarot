import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  error: null as string | null,
  retry: vi.fn(),
  status: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  remove: vi.fn(),
  end: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: () => undefined,
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: m.user, loading: false, error: m.error, retryConnection: m.retry }),
}));
vi.mock("@/lib/ai-conversations.functions", () => ({
  aiConversationStatusFn: m.status,
  aiListRoomsFn: m.list,
  aiGetRoomFn: m.get,
  aiCreateRoomFn: m.create,
  aiSendTurnFn: m.send,
  aiDeleteRoomFn: m.remove,
  aiEndTurnFn: m.end,
}));
import { AiConversationsPage } from "./ai-conversations";
const room = {
  id: "room-a",
  title: "내 대화",
  persona: "mind",
  revision: 1,
  messageCount: 0,
  createdAt: "2026-10-28",
  updatedAt: "2026-10-28",
};
const detail = { room, messages: [], total: 0, page: 1, size: 20, pendingRequest: null };
beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "owner-a" };
  m.error = null;
  m.status.mockResolvedValue({ available: false });
  m.list.mockResolvedValue({ items: [room], total: 1, page: 1, size: 10 });
  m.get.mockResolvedValue(detail);
  m.create.mockResolvedValue(room);
  m.remove.mockResolvedValue({ id: room.id, deleted: true });
});
describe("AI room UI foundation", () => {
  it("returns guests to the selected room and can retry a lost account connection", () => {
    m.user = null;
    const id = "22222222-2222-4222-8222-222222222222";
    const view = render(<AiConversationsPage roomId={id} onSelect={vi.fn()} />);
    const login = new URL(
      screen.getByRole("link", { name: /로그인 후/ }).getAttribute("href")!,
      "http://localhost",
    );
    expect(login.searchParams.get("redirectTo")).toBe("/ai-conversations?roomId=" + id);
    m.error = "로그인에 연결하지 못했어요.";
    view.rerender(<AiConversationsPage roomId={id} onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(m.retry).toHaveBeenCalledOnce();
    expect(m.get).not.toHaveBeenCalled();
  });
  it("honestly disables answers while room creation and existing history remain accessible", async () => {
    const select = vi.fn(),
      view = render(<AiConversationsPage onSelect={select} />);
    await screen.findByText(/지금은 AI 답변을 받을 수 없어요/);
    fireEvent.change(screen.getByRole("textbox", { name: "대화방 이름" }), {
      target: { value: "내 새 대화" },
    });
    fireEvent.click(screen.getByRole("button", { name: "대화방 만들기" }));
    await waitFor(() => expect(select).toHaveBeenCalledWith(room.id));
    expect(m.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: "내 새 대화",
        persona: "mind",
        requestId: expect.any(String),
      }),
    });
    view.rerender(<AiConversationsPage roomId={room.id} onSelect={select} />);
    await screen.findByText("아직 메시지가 없어요.");
    expect(screen.getByRole("textbox", { name: "메시지" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "보내기" })).toBeDisabled();
    expect(m.send).not.toHaveBeenCalled();
  });
  it("deletes only after the action-labelled confirmation while provider is unavailable", async () => {
    const select = vi.fn();
    render(<AiConversationsPage roomId={room.id} onSelect={select} />);
    fireEvent.click(await screen.findByRole("button", { name: "대화 삭제" }));
    expect(m.remove).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "대화 삭제" }),
    );
    await waitFor(() =>
      expect(m.remove).toHaveBeenCalledWith({
        data: { id: room.id, requestId: expect.any(String) },
      }),
    );
    expect(select).toHaveBeenCalledWith(undefined);
  });
  it("discards the previous account's late history response", async () => {
    let finish!: (value: typeof detail) => void;
    m.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<AiConversationsPage roomId={room.id} onSelect={vi.fn()} />);
    await waitFor(() => expect(m.get).toHaveBeenCalled());
    m.user = { id: "owner-b" };
    m.get.mockRejectedValue(new Error("이 대화는 볼 수 없어요."));
    view.rerender(<AiConversationsPage roomId={room.id} onSelect={vi.fn()} />);
    await screen.findByRole("alert");
    await act(async () => finish({ ...detail, room: { ...room, title: "이전 계정 비공개 제목" } }));
    expect(screen.queryByText("이전 계정 비공개 제목")).not.toBeInTheDocument();
  });
});
