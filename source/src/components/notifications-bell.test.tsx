import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MouseEventHandler, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notificationDestination } from "@/lib/notification-destination";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  query: vi.fn(),
  broadcast: vi.fn(),
}));
type Query = {
  kind: "list" | "count" | "update";
  filters: Record<string, unknown>;
  patch?: { read_at: string };
};
type Row = {
  id: string;
  title: string;
  body: string | null;
  type: string;
  read_at: string | null;
  created_at: string;
  destination: string | null;
};
const events: ((event: { data: unknown }) => void)[] = [];
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    onClick,
  }: {
    to: string;
    children: ReactNode;
    onClick?: MouseEventHandler<HTMLAnchorElement>;
  }) => (
    <a
      href={to}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => children,
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const value: Query = { kind: "list", filters: {} };
      const chain = {
        select: (_columns: string, options?: { count: string }) => {
          value.kind = options ? "count" : "list";
          return chain;
        },
        update: (patch: Query["patch"]) => {
          value.kind = "update";
          value.patch = patch;
          return chain;
        },
        eq: (key: string, v: unknown) => {
          value.filters[key] = v;
          return chain;
        },
        is: (key: string, v: unknown) => {
          value.filters[key] = v;
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
          Promise.resolve(mocks.query(value)).then(resolve, reject),
      };
      return chain;
    },
    channel: () => {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeChannel: vi.fn(),
  },
}));
import { NotificationsBell } from "./notifications-bell";
const row = (
  id = "first",
  title = "내 댓글에 답글이 등록됐어요",
  destination: string | null = "/news/20000000-0000-4000-8000-000000000001",
): Row => ({
  id,
  title,
  body: "해당 화면에서 확인해 주세요.",
  type: "news_reply",
  read_at: null,
  created_at: "2026-10-28T00:00:00Z",
  destination,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let rows: Record<string, Row[]>;
beforeEach(() => {
  vi.clearAllMocks();
  events.length = 0;
  mocks.user = { id: "owner-a" };
  rows = { "owner-a": [row()], "owner-b": [row("second", "새 계정 알림")] };
  mocks.query.mockImplementation(async (query: Query) => {
    const owned = rows[query.filters.user_id as string] ?? [];
    if (query.kind === "update") {
      for (const item of owned)
        if (!item.read_at && (!query.filters.id || item.id === query.filters.id))
          item.read_at = query.patch!.read_at;
      return { error: null };
    }
    return query.kind === "count"
      ? { count: owned.filter((item) => !item.read_at).length, error: null }
      : { data: owned.map((item) => ({ ...item })), error: null };
  });
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      set onmessage(handler: (event: { data: unknown }) => void) {
        events.push(handler);
      }
      postMessage(value: unknown) {
        mocks.broadcast(value);
      }
      close() {}
    },
  );
});
describe("notification ownership, committed read state and internal links", () => {
  it("keeps notifications unread while browsing and marks read through keyboard actions", async () => {
    const user = userEvent.setup();
    rows["owner-a"].push(row("notice", "별도 연결 없는 안내", null));
    render(<NotificationsBell />);
    const link = await screen.findByRole("link", { name: "내 댓글에 답글이 등록됐어요" });
    fireEvent(window, new Event("notifications:focus-latest"));
    await waitFor(() => expect(link.closest("li")).toHaveFocus());
    await user.hover(link);
    await user.tab();
    expect(link).toHaveFocus();
    expect(screen.getByRole("button", { name: "알림 (읽지 않음 2개)" })).toBeVisible();
    expect(mocks.query.mock.calls.filter(([query]) => query.kind === "update")).toHaveLength(0);

    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "알림 (읽지 않음 1개)" });
    expect(mocks.broadcast).toHaveBeenLastCalledWith({
      type: "read",
      userId: "owner-a",
      ids: ["first"],
    });
    expect(rows["owner-a"][1].read_at).toBeNull();

    const mark = screen.getByRole("button", { name: "별도 연결 없는 안내 읽음으로 표시" });
    const notice = mark.closest("li");
    await user.tab();
    expect(mark).toHaveFocus();
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "알림" });
    expect(notice).toHaveFocus();
    expect(mocks.broadcast).toHaveBeenLastCalledWith({
      type: "read",
      userId: "owner-a",
      ids: ["notice"],
    });
    expect(mocks.query.mock.calls.filter(([query]) => query.kind === "update")).toHaveLength(2);
    expect(rows["owner-b"][0].read_at).toBeNull();
  });
  it("accepts only exact internal destinations and never links arbitrary addresses", async () => {
    for (const value of [
      null,
      "//evil.invalid",
      "https://evil.invalid/news",
      "javascript:alert(1)",
      "/news/../admin",
      "/counselor-apply?redirect=https://evil.invalid",
      "/questions/00000000-0000-0000-0000-000000000000#x",
    ])
      expect(notificationDestination(value)).toBeNull();
    rows["owner-a"].push(row("unsafe", "외부 주소 알림", "https://evil.invalid"));
    render(<NotificationsBell />);
    expect(
      await screen.findByRole("link", { name: "내 댓글에 답글이 등록됐어요" }),
    ).toHaveAttribute("href", "/news/20000000-0000-4000-8000-000000000001");
    expect(screen.queryByRole("link", { name: "외부 주소 알림" })).not.toBeInTheDocument();
  });
  it("discards late account-A data after switching accounts and clears on signout", async () => {
    const late = deferred<{ data: Row[]; error: null }>();
    const implementation = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation((query: Query) =>
      query.kind === "list" && query.filters.user_id === "owner-a"
        ? late.promise
        : implementation(query),
    );
    const view = render(<NotificationsBell />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));
    mocks.user = { id: "owner-b" };
    view.rerender(<NotificationsBell />);
    expect(await screen.findByText("새 계정 알림")).toBeVisible();
    await act(async () =>
      late.resolve({ data: [row("private", "이전 계정 비공개 알림")], error: null }),
    );
    expect(screen.queryByText("이전 계정 비공개 알림")).not.toBeInTheDocument();
    mocks.user = null;
    view.rerender(<NotificationsBell />);
    expect(screen.queryByText("새 계정 알림")).not.toBeInTheDocument();
  });
  it("does not publish false reads on failure and marks all owned rows after server success", async () => {
    for (let i = 0; i < 25; i++) rows["owner-a"].push(row(`extra-${i}`));
    render(<NotificationsBell />);
    await screen.findByRole("button", { name: "알림 (읽지 않음 26개)" });
    const pending = deferred<{ error: { message: string } | null }>();
    const implementation = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementationOnce((query: Query) =>
      query.kind === "update" ? pending.promise : implementation(query),
    );
    fireEvent.click(screen.getByRole("button", { name: "모두 읽음" }));
    expect(mocks.broadcast).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ error: { message: "offline" } }));
    expect(await screen.findByRole("alert")).toHaveTextContent("읽음 처리에 실패");
    expect(screen.getByRole("button", { name: "알림 (읽지 않음 26개)" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "모두 읽음" }));
    await screen.findByRole("button", { name: "알림" });
    expect(mocks.broadcast).toHaveBeenCalledExactlyOnceWith({ type: "read", userId: "owner-a" });
    expect(rows["owner-a"].every((item) => item.read_at)).toBe(true);
    expect(rows["owner-b"][0].read_at).toBeNull();
    const update = mocks.query.mock.calls.filter(([query]) => query.kind === "update").at(-1)![0];
    expect(update.filters).toEqual({ user_id: "owner-a", read_at: null });
  });
  it("re-queries a same-account tab event but ignores another account and event contents", async () => {
    render(<NotificationsBell />);
    await screen.findByRole("button", { name: "알림 (읽지 않음 1개)" });
    const before = mocks.query.mock.calls.length;
    act(() => events[0]({ data: { type: "read", userId: "owner-b" } }));
    expect(mocks.query).toHaveBeenCalledTimes(before);
    rows["owner-a"][0].read_at = "2026-10-28T01:00:00Z";
    await act(async () =>
      events[0]({
        data: {
          type: "read",
          userId: "owner-a",
          title: "위조 알림",
          destination: "https://evil.invalid",
        },
      }),
    );
    await screen.findByRole("button", { name: "알림" });
    expect(screen.queryByText("위조 알림")).not.toBeInTheDocument();
  });
  it("prevents an older refresh from reverting a newer committed read count", async () => {
    render(<NotificationsBell />);
    await screen.findByRole("button", { name: "알림 (읽지 않음 1개)" });
    const late = deferred<{ data: Row[]; error: null }>();
    const implementation = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementationOnce((query: Query) =>
      query.kind === "list" ? late.promise : implementation(query),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(4));
    rows["owner-a"][0].read_at = "2026-10-28T01:00:00Z";
    fireEvent(window, new Event("focus"));
    await screen.findByRole("button", { name: "알림" });
    await act(async () => late.resolve({ data: [row("stale", "늦은 옛 알림")], error: null }));
    expect(screen.queryByText("늦은 옛 알림")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "알림" })).toBeVisible();
  });
});
