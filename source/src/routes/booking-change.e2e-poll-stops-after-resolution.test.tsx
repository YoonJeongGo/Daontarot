import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * pending 이 approved/rejected 로 전이된 이후에는 폴링 인터벌이 더 이상
 * 실행되지 않아야 한다. 본 테스트는 bookings.maybeSingle 호출 횟수를
 * 추적해, 상태 전이 이후 추가 시간이 흘러도 호출 수가 늘지 않는지 검증한다.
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

function makeClient(getBooking: () => Booking, counters: { bookingFetches: number }) {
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
        maybeSingle: async () => {
          if (table === "bookings") counters.bookingFetches += 1;
          return { data: table === "bookings" ? getBooking() : null, error: null };
        },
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

async function mountPage(getBooking: () => Booking, counters: { bookingFetches: number }) {
  vi.resetModules();
  const client = makeClient(getBooking, counters);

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
    const mod = await makeRouterModule({ tab: "history" });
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

describe("/booking-change/$bookingId — e2e: 상태 확정 후 폴링 중단", () => {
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

  it("approved 전이 이후 시간이 더 흘러도 추가 폴링 fetch 가 발생하지 않는다", async () => {
    let current: Booking = basePending();
    const counters = { bookingFetches: 0 };
    await mountPage(() => current, counters);

    await waitFor(() => {
      expect(document.body.textContent ?? "").toMatch(/변경 대기 중/);
    });

    // approved 로 서버 상태 전환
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
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());

    // 전이 직후의 fetch 횟수를 기준으로 잡고, 시간이 더 흘러도 추가 호출이
    // 없어야 한다.
    const baseline = counters.bookingFetches;
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(counters.bookingFetches).toBe(baseline);
  });

  it("rejected 전이 이후에도 추가 폴링 fetch 가 발생하지 않는다", async () => {
    let current: Booking = basePending();
    const counters = { bookingFetches: 0 };
    await mountPage(() => current, counters);

    await waitFor(() => {
      expect(document.body.textContent ?? "").toMatch(/변경 대기 중/);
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
    await waitFor(() => expect(toastError).toHaveBeenCalled());

    const baseline = counters.bookingFetches;
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(counters.bookingFetches).toBe(baseline);
  });
});
