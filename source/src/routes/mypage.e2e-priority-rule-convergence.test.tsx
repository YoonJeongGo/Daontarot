import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 사용자/운영 규칙으로 "취소 우선" 또는 "결제 확정 우선" 정책이 정해져
 * 있을 때, 결제 완료와 상담 취소 이벤트가 임의의 순서로 도착해도
 * /mypage 예약 카드가 정책이 정한 최종 상태로 반드시 수렴하는지 검증한다.
 *
 * 실제 정책은 서버(bookings 테이블 커밋 순서)가 강제하므로, 테스트는
 * "정책에서 승자에 해당하는 이벤트를 마지막 커밋으로 보낸다"는 계약을
 * 시뮬레이션하고, UI 가 그 마지막 커밋 상태로 항상 수렴함을 확인한다.
 *
 *  - 취소 우선(cancel-wins): 어떤 순서로 결제/취소가 인터리브되어도,
 *    최종 커밋이 cancelled → "지난 상담"에 "취소" 배지로 수렴, 카드 1건.
 *  - 결제 확정 우선(paid-wins): 어떤 순서로 취소/결제가 인터리브되어도,
 *    최종 커밋이 confirmed(paid) → "예정된 상담 (1)"에 "예약 확정",
 *    "지난 상담" 섹션 없음.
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

const userId = "99999999-9999-9999-9999-999999999999";
const bookingId = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";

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

type Policy = "cancel-wins" | "paid-wins";

/**
 * 주어진 정책이 결정한 최종 승자 이벤트를 마지막으로 두고, 나머지
 * 이벤트들을 임의의 순서로 인터리브하여 전달한다.
 */
function withPriority(
  policy: Policy,
  interleaved: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const winner = policy === "cancel-wins" ? cancelPatch : paidPatch;
  return [...interleaved, winner];
}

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

describe("/mypage — 우선순위 규칙(취소 우선 / 결제 확정 우선)에 따른 수렴", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  describe("취소 우선 정책", () => {
    it("결제 후 취소 순으로 인터리브돼도 최종은 '취소'로 수렴한다", async () => {
      await renderWithEvents(withPriority("cancel-wins", [paidPatch]));
      await waitFor(() => {
        const t = document.body.textContent ?? "";
        expect(t).toContain("예정된 상담 (0)");
        expect(t).toContain("지난 상담");
        expect(t).toContain("취소");
        expect(t).not.toContain("예약 확정");
        expect(t).not.toContain("입금 대기");
      });
    });

    it("결제/취소/결제 인터리브 후에도 최종은 '취소'로 수렴한다", async () => {
      await renderWithEvents(withPriority("cancel-wins", [paidPatch, cancelPatch, paidPatch]));
      await waitFor(() => {
        const t = document.body.textContent ?? "";
        expect(t).toContain("예정된 상담 (0)");
        expect(t).toContain("취소");
        expect(t).not.toContain("예약 확정");
      });
    });
  });

  describe("결제 확정 우선 정책", () => {
    it("취소 후 결제 순으로 인터리브돼도 최종은 '예약 확정'으로 수렴한다", async () => {
      await renderWithEvents(withPriority("paid-wins", [cancelPatch]));
      await waitFor(() => {
        const t = document.body.textContent ?? "";
        expect(t).toContain("예정된 상담 (1)");
        expect(t).toContain("예약 확정");
        expect(t).not.toContain("지난 상담");
        expect(t).not.toContain("입금 대기");
      });
    });

    it("취소/결제/취소 인터리브 후에도 최종은 '예약 확정'으로 수렴한다", async () => {
      await renderWithEvents(withPriority("paid-wins", [cancelPatch, paidPatch, cancelPatch]));
      await waitFor(() => {
        const t = document.body.textContent ?? "";
        expect(t).toContain("예정된 상담 (1)");
        expect(t).toContain("예약 확정");
        expect(t).not.toContain("지난 상담");
      });
    });
  });
});
