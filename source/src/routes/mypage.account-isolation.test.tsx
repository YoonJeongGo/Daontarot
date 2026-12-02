import type { ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installRouteHarness, makeSupabaseClient, type HarnessAuth } from "@/test/route-harness";

const signals = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }));
const saveName = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/profile.functions", () => ({ saveDisplayNameFn: saveName }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: Object.assign(vi.fn(), signals) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/bc-debug-panel", () => ({ BcDebugPanel: () => null }));
vi.mock("@/components/bc-test-panel", () => ({ BcTestPanel: () => null }));
vi.mock("@/components/tarot-history", () => ({ TarotHistory: () => null }));
vi.mock("@/components/tarotist-reviews", () => ({ BookingReviewEntry: () => null }));
vi.mock("@/components/export-history-list", () => ({ ExportHistoryList: () => null }));

const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
type Result = { data: unknown; error: null };
type Handler = (payload: Record<string, unknown>) => void;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function booking(owner: string, extra = {}) {
  return {
    id: `booking-${owner}`,
    user_id: owner,
    booking_date: "2099-01-05",
    booking_time: "10:00:00",
    status: "confirmed",
    price: 45000,
    paid_at: "2026-01-01T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: owner === A ? "A전용상담사" : "B전용상담사", title: "합성" },
    ...extra,
  };
}
async function setup() {
  const auth: HarnessAuth = { user: { id: A, email: "a@example.test" } };
  const joins = deferred<Result>();
  const callbacks = new Map<string, Handler[]>();
  const base = makeSupabaseClient();
  const client = {
    ...base,
    from: vi.fn((table: string) => {
      const owner = auth.user!.id;
      const fixture = makeSupabaseClient({
        bookings: { list: [booking(owner)] },
        profiles: { single: { display_name: owner === A ? "A이름" : "B이름", avatar_url: null } },
      });
      const builder = fixture.from(table);
      if (table === "bookings") builder.maybeSingle = () => joins.promise;
      return builder;
    }),
    channel: (name = "") => {
      const handlers: Handler[] = [];
      callbacks.set(name, handlers);
      const channel = {
        on: (_event: string, _filter: unknown, handler: Handler) => {
          handlers.push(handler);
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: vi.fn(),
  };
  installRouteHarness({ reset: true, auth, supabase: client });
  const { Route } = await import("./mypage");
  const MyPage = Route.options.component as ComponentType;
  const view = render(<MyPage />);
  await screen.findByText("A이름 님");
  const switchToB = () => {
    auth.user = { id: B, email: "b@example.test" };
    view.rerender(<MyPage />);
  };
  return { auth, callbacks, client, joins, MyPage, view, switchToB };
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.resetModules();
});

it("preserves a profile draft on same-account refresh and removes it immediately for another account", async () => {
  const { auth, MyPage, view, switchToB } = await setup();
  fireEvent.click(screen.getByRole("button", { name: "프로필 편집" }));
  const input = screen.getByPlaceholderText("표시할 이름");
  fireEvent.change(input, { target: { value: "A비공개편집중" } });
  auth.user = { ...auth.user!, refreshed: true };
  view.rerender(<MyPage />);
  expect(screen.getByPlaceholderText("표시할 이름")).toBe(input);
  expect(input).toHaveValue("A비공개편집중");
  switchToB();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue("A비공개편집중")).not.toBeInTheDocument();
  await screen.findByText("B이름 님");
});

it("clears the old account cancellation target and consent when switching accounts", async () => {
  const { switchToB } = await setup();
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  switchToB();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await screen.findByText(/B전용상담사/);
});

it("ignores a removed subscription's INSERT, pending join response, and notification event", async () => {
  const { callbacks, client, joins, switchToB } = await setup();
  const oldBooking = callbacks.get(`mypage-bookings-${A}`)![0];
  const oldNotification = callbacks.get(`mypage-notif:${A}`)![0];
  await act(async () => {
    oldBooking({ eventType: "INSERT", new: booking(A, { id: "delayed-join" }), old: {} });
  });
  switchToB();
  await screen.findByText(/B전용상담사/);
  const queriesBeforeOldEvent = client.from.mock.calls.length;
  await act(async () => {
    oldBooking({ eventType: "INSERT", new: booking(A, { id: "late-a" }), old: {} });
    oldNotification({ new: { read_at: null } });
    joins.resolve({ data: booking(A, { id: "delayed-join" }), error: null });
  });
  expect(client.from.mock.calls.length).toBe(queriesBeforeOldEvent);
  expect(screen.queryByText(/A전용상담사/)).not.toBeInTheDocument();
  expect(screen.getByTestId("mypage-unread-badge")).toHaveAttribute("data-unread-count", "0");
});

it.each(["success", "failure"] as const)(
  "does not display the previous account's late profile save %s",
  async (result) => {
    const pending = deferred<{ displayName: string }>();
    saveName.mockReturnValueOnce(pending.promise);
    const { switchToB } = await setup();
    fireEvent.click(screen.getByRole("button", { name: "프로필 편집" }));
    fireEvent.change(screen.getByPlaceholderText("표시할 이름"), {
      target: { value: "A늦은저장" },
    });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(saveName).toHaveBeenCalledOnce());
    switchToB();
    await screen.findByText("B이름 님");
    await act(async () => {
      if (result === "success") pending.resolve({ displayName: "A늦은저장" });
      else pending.reject(new Error("A개인정보포함오류"));
    });
    expect(signals.success).not.toHaveBeenCalled();
    expect(signals.error).not.toHaveBeenCalled();
    expect(screen.queryByText("A늦은저장 님")).not.toBeInTheDocument();
    expect(screen.getByText("B이름 님")).toBeInTheDocument();
  },
);
