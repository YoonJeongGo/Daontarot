import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 여러 탭/브라우저에서 동일한 예약의 취소를 동시에 완료하는 상황을
 * 시뮬레이션한다. Postgres 는 커밋을 직렬화하고 realtime 은 커밋 순으로
 * 이벤트를 전달하므로, 마이페이지 카드는 최종적으로 "취소됨" 상태로
 * 수렴해야 한다. 중간에 다른 상태 변경(재예약 pending, 확정 복원 등)이
 * 인터리브되어 도착하더라도 마지막 커밋이 cancelled 라면
 * "예정된 상담"에서 사라지고 "지난 상담"에 "취소" 배지로 나타난다.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._a: unknown[]) => undefined, {
    success: toastSuccess,
    error: toastError,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
  Toaster: () => null,
}));

const userId = "77777777-7777-7777-7777-777777777777";
const bookingId = "cccccccc-cccc-cccc-cccc-cccccccccccc";

type Handler = (payload: unknown) => void;

function makeClient(opts: {
  initialBookings: Array<Record<string, unknown>>;
  captureBookingsHandler: (h: Handler) => void;
}) {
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
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
          const data = table === "bookings" ? opts.initialBookings : [];
          return resolve({ data, error: null });
        },
      });
      return builder;
    },
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = (_evt: string, cfg: unknown, handler: Handler) => {
        const table = (cfg as { table?: string } | undefined)?.table;
        if (table === "bookings") opts.captureBookingsHandler(handler);
        return ch;
      };
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
      signOut: async () => ({ error: null }),
    },
  };
}

function mockRouter() {
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({});
    const Link = (props: Record<string, unknown> & { children?: React.ReactNode }) => {
      const {
        activeProps: _a,
        activeOptions: _o,
        preload: _p,
        to,
        search: _s,
        params: _pp,
        children,
        ...rest
      } = props as Record<string, unknown> & { children?: React.ReactNode };
      return (
        <a href={String(to ?? "#")} {...(rest as Record<string, unknown>)}>
          {children as React.ReactNode}
        </a>
      );
    };
    return {
      ...mod,
      Link,
      useNavigate: () => () => {},
      useParams: () => ({}),
    };
  });
}

describe("/mypage — 여러 탭 동시 취소 → 최종 '취소됨'으로 수렴", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("두 탭의 cancel UPDATE 가 인터리브되어도 최종적으로 '취소' 상태로 수렴한다", async () => {
    let handler: Handler | null = null;

    const initial = {
      id: bookingId,
      booking_date: "2099-09-01",
      booking_time: "10:00:00",
      status: "confirmed",
      price: 50000,
      paid_at: "2099-08-30T09:00:00Z",
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      refund_amount: null,
      refund_policy_applied: null,
      cancelled_at: null,
      tarotists: { name: "다온", title: "타로 마스터" },
    };

    const tabA = {
      status: "cancelled",
      cancelled_at: "2099-08-31T11:00:00Z",
      refund_amount: 50000,
      refund_policy_applied: "full_refund",
    };
    const tabB = {
      status: "cancelled",
      cancelled_at: "2099-08-31T11:00:05Z",
      refund_amount: 25000,
      refund_policy_applied: "partial_refund",
    };

    vi.resetModules();
    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeClient({
        initialBookings: [initial],
        captureBookingsHandler: (h) => {
          handler = h;
        },
      }),
    }));
    mockRouter();

    const mypageMod = await import("./mypage");
    const MyPage = mypageMod.Route.options.component as React.ComponentType;
    render(<MyPage />);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("예약 확정");
    });
    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    await act(async () => {
      for (const s of [tabA, tabB, tabA, tabB]) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...s },
          old: { id: bookingId },
        });
      }
    });

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });
  });

  it("cancel 사이에 다른 상태 이벤트가 섞여도 마지막 커밋이 cancelled 면 카드가 취소로 수렴한다", async () => {
    let handler: Handler | null = null;

    const initial = {
      id: bookingId,
      booking_date: "2099-09-10",
      booking_time: "14:00:00",
      status: "confirmed",
      price: 50000,
      paid_at: "2099-09-01T00:00:00Z",
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      refund_amount: null,
      refund_policy_applied: null,
      cancelled_at: null,
      tarotists: { name: "다온", title: "타로 마스터" },
    };

    const reschedulePending = {
      status: "confirmed",
      pending_reschedule_date: "2099-09-11",
      pending_reschedule_time: "15:00:00",
      reschedule_status: "pending",
    };
    const backToConfirmed = {
      status: "confirmed",
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
    };
    const finalCancel = {
      status: "cancelled",
      cancelled_at: "2099-09-05T00:00:00Z",
      refund_amount: 50000,
      refund_policy_applied: "full_refund",
    };

    vi.resetModules();
    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeClient({
        initialBookings: [initial],
        captureBookingsHandler: (h) => {
          handler = h;
        },
      }),
    }));
    mockRouter();

    const mypageMod = await import("./mypage");
    const MyPage = mypageMod.Route.options.component as React.ComponentType;
    render(<MyPage />);

    await waitFor(() => {
      expect(document.body.textContent ?? "").toContain("예정된 상담 (1)");
    });
    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    await act(async () => {
      for (const s of [reschedulePending, backToConfirmed, finalCancel]) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...s },
          old: { id: bookingId },
        });
      }
    });

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });
  });
});
