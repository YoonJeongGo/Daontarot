import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * pending → approved/rejected 폴링 자동 갱신 e2e
 *
 * 페이지가 reschedule_status='pending' 인 booking 으로 마운트되면 10초 간격
 * 으로 silent reload 가 실행된다. 다음 reload 가 다른 상태(승인/반려) 의
 * booking 을 받으면 토스트와 화면 안내 문구가 즉시 갱신되어야 한다.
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

describe("/booking-change/$bookingId — e2e: pending 폴링으로 승인/반려 자동 반영", () => {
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

  it("pending → approved 로 바뀌면 폴링 후 성공 토스트와 안내 문구가 갱신된다", async () => {
    let current: Booking = basePending();
    await mountPage(() => current);

    await waitFor(() => {
      expect(document.body.textContent ?? "").toMatch(/변경 대기 중/);
    });

    // 서버 측 상태가 approved 로 바뀐 시나리오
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
      expect(toastSuccess).toHaveBeenCalled();
    });
    const successArgs = toastSuccess.mock.calls.map((c) => String(c[0])).join("\n");
    expect(successArgs).toMatch(/승인/);

    await waitFor(() => {
      expect(document.body.textContent ?? "").not.toMatch(/변경 대기 중/);
    });
  });

  it("pending → rejected 로 바뀌면 폴링 후 에러 토스트가 표시된다", async () => {
    let current: Booking = basePending();
    await mountPage(() => current);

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

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    const errorArgs = toastError.mock.calls.map((c) => String(c[0])).join("\n");
    expect(errorArgs).toMatch(/반려/);
  });
});
