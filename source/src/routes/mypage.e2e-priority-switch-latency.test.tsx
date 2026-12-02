import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 관리자에서 상담 우선순위(cancel-wins / paid-wins)를 변경한 직후,
 * 결제/취소 실시간 이벤트가 도착했을 때 /mypage 예약 카드가 새 정책이
 * 정한 최종 상태로 반영되기까지의 지연 시간을 측정하고, 허용 기준
 * (LATENCY_BUDGET_MS) 이내인지 확인한다.
 *
 * 실제 정책은 서버(bookings 커밋 순서)가 강제하므로, 정책 변경은
 * "이후 도착하는 이벤트 시퀀스의 최종 승자가 새 정책 값으로 바뀐다"로
 * 시뮬레이션한다. 지연 시간은 마지막(=승자) 이벤트를 채널에 주입한
 * 시점부터, 카드 상태가 새 정책이 규정한 텍스트로 렌더된 시점까지를
 * performance.now() 로 측정한다.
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
const bookingId = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd";

// 허용 기준: 마지막 커밋 이벤트 도착 → 카드가 새 정책 상태로 반영될 때까지.
// 실시간 채널 처리 + React 렌더 사이클에 넉넉한 마진을 둔다.
const LATENCY_BUDGET_MS = 1500;

type Handler = (payload: unknown) => void;
type Policy = "cancel-wins" | "paid-wins";

let currentPolicy: Policy = "cancel-wins";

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
        maybeSingle: async () => {
          if (table === "app_settings") {
            return { data: { value: currentPolicy }, error: null };
          }
          return { data: null, error: null };
        },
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
    booking_date: "2099-12-24",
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
  paid_at: "2099-12-23T09:00:00Z",
};
const cancelPatch = {
  status: "cancelled",
  cancelled_at: "2099-12-23T09:00:05Z",
  refund_amount: 50000,
  refund_policy_applied: "full_refund",
};

describe("/mypage — 상담 우선순위 변경 후 이벤트 반영 지연 측정", () => {
  let handler: Handler | null = null;
  const initial = baseBooking();

  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
    handler = null;
    currentPolicy = "cancel-wins";
  });
  afterEach(() => {
    vi.resetModules();
  });

  async function mount() {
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
  }

  function dispatch(patch: Record<string, unknown>) {
    handler!({
      eventType: "UPDATE",
      new: { ...initial, ...patch },
      old: { id: bookingId },
    });
  }

  /**
   * 인터리브 이벤트와 마지막 승자 이벤트를 순서대로 주입한 뒤,
   * 카드가 새 정책 최종 상태로 반영되기까지의 지연을 측정한다.
   *
   * 수렴 판정은 "예정된 상담 (N)" 카운트로만 판별한다 — 결제 확정은
   * upcoming=1, 취소는 upcoming=0. mypage 의 필터 SelectItem 에
   * "예약 확정" 문자열이 상시 렌더될 수 있어 배지 텍스트로는
   * 판정하지 않는다.
   */
  async function measureConvergence(policy: Policy): Promise<number> {
    const interleaved = [paidPatch, cancelPatch, paidPatch];
    const winner = policy === "cancel-wins" ? cancelPatch : paidPatch;
    const expectedCount = policy === "cancel-wins" ? "예정된 상담 (0)" : "예정된 상담 (1)";
    const forbiddenCount = policy === "cancel-wins" ? "예정된 상담 (1)" : "예정된 상담 (0)";

    const t0 = performance.now();
    await act(async () => {
      for (const p of interleaved) dispatch(p);
      dispatch(winner);
    });
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain(expectedCount);
      expect(t).not.toContain(forbiddenCount);
    });
    return performance.now() - t0;
  }

  it("cancel-wins → paid-wins 전환 후 반영 지연이 예산 이내다", async () => {
    currentPolicy = "cancel-wins";
    await mount();

    const cancelLatency = await measureConvergence("cancel-wins");

    // 관리자에서 정책 변경 (app_settings 값 스위치)
    currentPolicy = "paid-wins";

    const paidLatency = await measureConvergence("paid-wins");

    // 로그로 기록 (실패 원인 파악용)

    console.log(
      `[priority-switch-latency] cancel-wins=${cancelLatency.toFixed(1)}ms, paid-wins=${paidLatency.toFixed(1)}ms, budget=${LATENCY_BUDGET_MS}ms`,
    );

    expect(cancelLatency).toBeGreaterThanOrEqual(0);
    expect(paidLatency).toBeGreaterThanOrEqual(0);
    expect(cancelLatency).toBeLessThan(LATENCY_BUDGET_MS);
    expect(paidLatency).toBeLessThan(LATENCY_BUDGET_MS);
  });

  it("paid-wins → cancel-wins 전환 후 반영 지연이 예산 이내다", async () => {
    currentPolicy = "paid-wins";
    await mount();

    const paidLatency = await measureConvergence("paid-wins");

    currentPolicy = "cancel-wins";

    const cancelLatency = await measureConvergence("cancel-wins");

    console.log(
      `[priority-switch-latency] paid-wins=${paidLatency.toFixed(1)}ms, cancel-wins=${cancelLatency.toFixed(1)}ms, budget=${LATENCY_BUDGET_MS}ms`,
    );

    expect(paidLatency).toBeLessThan(LATENCY_BUDGET_MS);
    expect(cancelLatency).toBeLessThan(LATENCY_BUDGET_MS);
  });
});
