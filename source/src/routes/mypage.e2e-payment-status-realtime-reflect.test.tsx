import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 결제 완료 후 /mypage 예약 카드 상태(결제됨)가 실시간으로 반영되는지 검증한다.
 * 사용자의 입금 보고는 paid_at + confirmed를 한 번에 반영한다.
 * 과거 paid_at만 있는 데이터도 "입금 확인 중"으로 되돌리지 않고
 * "결제 완료"로 표시하며, 최종 confirmed 이벤트에 수렴해야 한다.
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

const userId = "66666666-6666-6666-6666-666666666666";
const bookingId = "99999999-9999-9999-9999-999999999999";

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

describe("/mypage — 결제 완료 후 예약 카드 상태 실시간 반영", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it.each([
    { name: "입금 보고의 자동 확정 이벤트가 즉시 반영된다", legacyPaidOnly: false },
    {
      name: "과거 paid_at 단독 데이터도 결제 완료로 보호하고 확정 이벤트에 수렴한다",
      legacyPaidOnly: true,
    },
  ])("$name", async ({ legacyPaidOnly }) => {
    let handler: Handler | null = null;

    const initial = {
      id: bookingId,
      booking_date: "2099-06-01",
      booking_time: "10:00:00",
      status: "pending_payment",
      price: 50000,
      paid_at: null,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      tarotists: { name: "다온", title: "타로 마스터" },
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

    const mypageMod = await import("./mypage");
    const MyPage = mypageMod.Route.options.component as React.ComponentType;
    render(<MyPage />);

    // 최초: "입금 대기" 배지가 표시되고 결제/확정 배지는 아직 없다.
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("입금 대기");
      expect(t).not.toContain("입금 확인 중");
      expect(t).not.toContain("예약 확정");
    });

    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    if (legacyPaidOnly) {
      // Historical partial state is a compatibility case, not a manual approval step.
      act(() =>
        handler!({
          eventType: "UPDATE",
          new: { ...initial, paid_at: "2099-05-30T09:00:00Z" },
          old: { id: bookingId },
        }),
      );
      await waitFor(() => {
        const t = document.body.textContent ?? "";
        expect(t).toContain("결제 완료");
        expect(t).not.toContain("입금 확인 중");
        expect(t).not.toContain("입금 대기");
        expect(document.querySelector('[data-testid="mypage-deposit-report-link"]')).toBeNull();
      });
    }

    // The current deposit-report RPC emits a paid, confirmed reservation together.
    const confirmedEvent = {
      eventType: "UPDATE",
      new: {
        ...initial,
        paid_at: "2099-05-30T09:00:00Z",
        payment_status: "paid",
        status: "confirmed",
      },
      old: { id: bookingId },
    };
    act(() => handler!(confirmedEvent));

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예약 확정");
      expect(t).not.toContain("입금 확인 중");
      expect(t).not.toContain("입금 대기");
      expect(document.querySelector('[data-testid="mypage-deposit-report-link"]')).toBeNull();
    });

    // Re-delivery must not add another booking or restore a payment-report CTA.
    act(() => handler!(confirmedEvent));
    expect(document.body.textContent).toContain("예정된 상담 (1)");
    expect(document.querySelector('[data-testid="mypage-deposit-report-link"]')).toBeNull();
  });
});
