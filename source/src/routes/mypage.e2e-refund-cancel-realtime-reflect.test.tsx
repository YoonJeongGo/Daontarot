import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 환불(또는 상담 취소) 완료 후 /mypage 예약 카드가 실시간으로
 * '취소됨' 상태로 반영되는지 검증한다.
 * bookings.status = "cancelled" UPDATE 이벤트가 도착하면
 *   - "예정된 상담" 목록에서 빠지고
 *   - "지난 상담" 섹션에 "취소" 배지로 나타나야 한다.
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
const bookingId = "88888888-8888-8888-8888-888888888888";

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

describe("/mypage — 환불/취소 완료 후 예약 카드 실시간 반영", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("status=cancelled UPDATE 이벤트가 도착하면 카드가 즉시 '취소' 상태로 이동한다", async () => {
    let handler: Handler | null = null;

    const initial = {
      id: bookingId,
      booking_date: "2099-06-01",
      booking_time: "10:00:00",
      status: "confirmed",
      price: 50000,
      paid_at: "2099-05-30T09:00:00Z",
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      refund_amount: null,
      refund_policy_applied: null,
      cancelled_at: null,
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

    // 최초: 예정된 상담(1)에 확정 배지 노출, 지난 상담 섹션 없음
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("예약 확정");
      expect(t).not.toContain("지난 상담");
    });

    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    // 환불(취소) 완료 → status=cancelled UPDATE 이벤트
    handler!({
      eventType: "UPDATE",
      new: {
        ...initial,
        status: "cancelled",
        cancelled_at: "2099-05-31T12:00:00Z",
        refund_amount: 50000,
        refund_policy_applied: "full_refund",
      },
      old: { id: bookingId },
    });

    await waitFor(() => {
      const t = document.body.textContent ?? "";
      // 예정된 상담에서 빠지고, 지난 상담에 "취소" 배지가 노출된다
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });
  });
});
