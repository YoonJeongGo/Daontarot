import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * approved/rejected 확정 직후, 사용자가 새 날짜/시간을 새로 고르기 전까지는
 * 변경/재요청 액션 버튼이 disabled 상태로 막혀 있어야 한다. 이는 폴링이나
 * 실시간 갱신으로 자동 전이된 직후에 빈 선택 상태로 의도치 않은 재요청이
 * 발생하지 않도록 보호하기 위함이다.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._args: unknown[]) => undefined, {
    success: toastSuccess,
    error: toastError,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "66666666-6666-6666-6666-666666666666";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;

function makeClient(getBooking: () => Booking) {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: chain,
        delete: chain,
        upsert: chain,
        eq: chain,
        neq: chain,
        in: chain,
        is: chain,
        order: chain,
        limit: chain,
        range: chain,
        gte: chain,
        lte: chain,
        gt: chain,
        lt: chain,
        maybeSingle: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: null }) => unknown) =>
          resolve({ data: [], error: null }),
      });
      return builder;
    },
    rpc: async () => ({ data: [], error: null }),
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
    },
  };
}

const navigateSpy = vi.fn();

async function mountPage(getBooking: () => Booking) {
  vi.resetModules();
  const client = makeClient(getBooking);

  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ slots: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );

  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({ tab: "change" });
    return {
      ...mod,
      useNavigate: () => navigateSpy,
      useParams: () => ({ bookingId }),
    };
  });

  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
}

function basePending(): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed",
    paid_at: "2026-05-01T00:00:00Z",
    pending_reschedule_date: "2099-01-02",
    pending_reschedule_time: "10:00:00",
    reschedule_status: "pending",
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

describe("/booking-change/$bookingId — e2e: approved/rejected 확정 후 액션 버튼 막힘", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("approved 전이 직후 새 시간 선택 전에는 '새 변경 승인 요청 보내기' 버튼이 disabled 다", async () => {
    let current: Booking = basePending();
    await mountPage(() => current);

    await waitFor(() => {
      expect(document.querySelector("[data-approval-state]")).not.toBeNull();
    });

    current = {
      ...basePending(),
      booking_date: "2099-01-02",
      booking_time: "10:00:00",
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "approved",
    };
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    await waitFor(() => {
      const state = document.querySelector("[data-approval-state]");
      expect(state?.getAttribute("data-approval-state")).toBe("approved");
    });

    const action = document.querySelector(
      "[data-approval-action='approved']",
    ) as HTMLButtonElement | null;
    expect(action).not.toBeNull();
    expect(action!.textContent ?? "").toMatch(/새 변경 승인 요청 보내기/);
    expect(action!.disabled).toBe(true);
  });

  it("rejected 전이 직후 새 시간 선택 전에는 '변경 승인 다시 요청하기' 버튼이 disabled 다", async () => {
    let current: Booking = basePending();
    await mountPage(() => current);

    await waitFor(() => {
      expect(document.querySelector("[data-approval-state]")).not.toBeNull();
    });

    current = {
      ...basePending(),
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "rejected",
    };
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    await waitFor(() => {
      const state = document.querySelector("[data-approval-state]");
      expect(state?.getAttribute("data-approval-state")).toBe("rejected");
    });

    const action = document.querySelector(
      "[data-approval-action='rejected']",
    ) as HTMLButtonElement | null;
    expect(action).not.toBeNull();
    expect(action!.textContent ?? "").toMatch(/변경 승인 다시 요청하기/);
    expect(action!.disabled).toBe(true);
  });
});
