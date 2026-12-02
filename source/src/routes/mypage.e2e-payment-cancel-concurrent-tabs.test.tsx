import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 여러 탭에서 동일 예약에 대해 결제 완료(paid_at + status=confirmed)와
 * 상담 취소(status=cancelled)를 동시에 진행하는 상황을 시뮬레이션한다.
 * Postgres 는 커밋을 직렬화하고 realtime 은 커밋 순으로 이벤트를 전달하므로
 * 최종 커밋의 상태가 그대로 UI 에 반영되어야 한다.
 *  - 마지막 커밋이 cancelled → "지난 상담"에 "취소" 배지로 수렴
 *  - 마지막 커밋이 confirmed(paid) → "예정된 상담"에 "예약 확정"으로 수렴
 * 어떤 경우에도 카드는 정확히 1건으로 유지되어야 한다.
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
const bookingId = "dddddddd-dddd-dddd-dddd-dddddddddddd";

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

function baseBooking() {
  return {
    id: bookingId,
    booking_date: "2099-10-01",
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
  paid_at: "2099-09-30T09:00:00Z",
};
const cancelPatch = {
  status: "cancelled",
  cancelled_at: "2099-09-30T09:00:05Z",
  refund_amount: 50000,
  refund_policy_applied: "full_refund",
};

async function renderWithEvents(events: Array<Record<string, unknown>>) {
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

  await act(async () => {
    for (const patch of events) {
      handler!({
        eventType: "UPDATE",
        new: { ...initial, ...patch },
        old: { id: bookingId },
      });
    }
  });
}

describe("/mypage — 결제와 취소가 여러 탭에서 동시에 진행 → 최종 커밋 상태로 수렴", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("결제 이벤트가 먼저, 취소 이벤트가 마지막에 도착하면 '취소'로 수렴한다", async () => {
    await renderWithEvents([paidPatch, cancelPatch]);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
      expect(t).not.toContain("입금 대기");
    });
  });

  it("두 종류 이벤트가 인터리브되어 도착해도 마지막 커밋이 cancelled 면 '취소'로 수렴한다", async () => {
    await renderWithEvents([paidPatch, cancelPatch, paidPatch, cancelPatch]);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });
  });

  it("마지막 커밋이 confirmed(paid) 면 '예약 확정'으로 수렴하고 카드는 1건이다", async () => {
    await renderWithEvents([cancelPatch, paidPatch]);

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("예약 확정");
      expect(t).not.toContain("지난 상담");
    });
  });
});
