import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 결제/취소 진행 중 /mypage 의 realtime 연결이 잠시 끊겼다가
 * 재연결된 뒤에도, 카드가 최종 커밋 상태로 규칙대로 수렴하는지 검증한다.
 *
 *  - 재연결 직후 도착하는 이벤트가 최종 상태(cancelled) 라면
 *    "지난 상담"에 "취소" 배지로 수렴한다.
 *  - 재연결 직후 도착하는 이벤트가 최종 상태(confirmed+paid) 라면
 *    "예정된 상담"에 "예약 확정"으로 수렴하며 카드는 1건이다.
 *  - 어떤 경우에도 끊긴 동안의 중간 상태(pending_payment/입금 대기 등)
 *    가 재연결 이후에 잔존하지 않는다.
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

const userId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const bookingId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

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
    return { ...mod, Link, useNavigate: () => () => {}, useParams: () => ({}) };
  });
}

function baseBooking() {
  return {
    id: bookingId,
    booking_date: "2099-11-11",
    booking_time: "10:00:00",
    status: "pending_payment",
    price: 50000,
    paid_at: null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    refund_amount: null,
    refund_policy_applied: null,
    cancelled_at: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  } as Record<string, unknown>;
}

const paidPatch = {
  status: "confirmed",
  paid_at: "2099-11-10T09:00:00Z",
};
const cancelPatch = {
  status: "cancelled",
  cancelled_at: "2099-11-10T09:05:00Z",
  refund_amount: 50000,
  refund_policy_applied: "full_refund",
};

async function setup() {
  let handler: Handler | null = null;
  const initial = baseBooking();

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

  const fire = async (patch: Record<string, unknown>) => {
    await act(async () => {
      handler!({
        eventType: "UPDATE",
        new: { ...initial, ...patch },
        old: { id: bookingId },
      });
    });
  };
  return { fire };
}

describe("/mypage — realtime 끊김/재연결 후 최종 상태 수렴", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("연결 끊긴 사이에 결제·취소가 진행되고, 재연결 후 최종 이벤트(cancelled)만 도착해도 '취소'로 수렴한다", async () => {
    const { fire } = await setup();
    // 끊긴 동안의 paidPatch/중간 상태 이벤트는 클라이언트에 전달되지 않는다.
    // 재연결 시 realtime 은 최신 커밋만 전달한다고 가정.
    await fire(cancelPatch);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
      expect(t).not.toContain("입금 대기");
    });
  });

  it("재연결 직전에 결제 이벤트가 먼저, 이어서 취소 이벤트가 배달돼도 '취소'로 수렴한다", async () => {
    const { fire } = await setup();
    // 재연결 직후 backlog 로 결제 이벤트 → 취소 이벤트 순으로 전달되는 상황
    await fire(paidPatch);
    await fire(cancelPatch);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });
  });

  it("재연결 후 최종 이벤트가 confirmed(paid) 면 '예약 확정' 카드 1건으로 수렴한다", async () => {
    const { fire } = await setup();
    await fire(paidPatch);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("예약 확정");
      expect(t).not.toContain("지난 상담");
      expect(t).not.toContain("입금 대기");
    });
  });
});
