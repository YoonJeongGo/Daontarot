import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * /consult 에서 새 예약이 생성되면(=bookings 테이블에 INSERT),
 * 마이페이지가 실시간으로 카드를 렌더링하고, INSERT payload 에는 없는
 * 조인 필드(tarotists.name/title) 까지 즉시 조인 조회로 보강되어
 * 상담사명·날짜·시간이 함께 표시되는지 검증한다.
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

const userId = "44444444-4444-4444-4444-444444444444";
const newBookingId = "77777777-7777-7777-7777-777777777777";
const tarotistName = "다온";
const tarotistTitle = "타로 마스터";
const bookingDate = "2099-04-20"; // 월요일
const bookingTime = "20:00:00";

type Handler = (payload: unknown) => void;

function makeClient(opts: {
  initialBookings: Array<Record<string, unknown>>;
  enrichedById: Record<string, Record<string, unknown>>;
  captureHandler: (h: Handler) => void;
}) {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      let filterId: string | null = null;
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: chain,
        delete: chain,
        upsert: chain,
        eq: (col: string, val: unknown) => {
          if (col === "id") filterId = String(val);
          return builder;
        },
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
          if (table === "bookings" && filterId && opts.enrichedById[filterId]) {
            return { data: opts.enrichedById[filterId], error: null };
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
      ch.on = (_evt: string, _cfg: unknown, handler: Handler) => {
        opts.captureHandler(handler);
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

describe("/mypage — /consult INSERT 실시간 반영 + 조인 보강", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("realtime INSERT 이벤트가 오면 카드가 즉시 나타나고 상담사명까지 보강된다", async () => {
    let handler: Handler | null = null;

    // realtime INSERT payload — 조인된 tarotists 정보 없음.
    const insertPayload = {
      eventType: "INSERT",
      new: {
        id: newBookingId,
        booking_date: bookingDate,
        booking_time: bookingTime,
        status: "pending_payment",
        price: 50000,
        paid_at: null,
        pending_reschedule_date: null,
        pending_reschedule_time: null,
        reschedule_status: null,
        tarotists: null,
      },
      old: null,
    };

    // 조인 보강 조회 결과 — tarotists 정보 포함.
    const enriched = {
      id: newBookingId,
      booking_date: bookingDate,
      booking_time: bookingTime,
      status: "pending_payment",
      price: 50000,
      paid_at: null,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      tarotists: { name: tarotistName, title: tarotistTitle },
    };

    vi.resetModules();
    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeClient({
        initialBookings: [],
        enrichedById: { [newBookingId]: enriched },
        captureHandler: (h) => {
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

    // 최초에는 예정된 상담 0건
    await waitFor(() => {
      expect(document.body.textContent ?? "").toContain("예정된 상담 (0)");
    });

    // realtime handler 가 구독됐어야 한다
    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    // /consult 에서 새 예약을 만든 상황을 시뮬레이션.
    handler!(insertPayload);

    // 카드가 즉시 1건으로 늘어나고, 날짜/시간이 노출된다.
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain("예정된 상담 (1)");
      expect(text).toContain(bookingTime.slice(0, 5));
    });

    // 그리고 조인 보강 조회가 완료되면 상담사명/타이틀까지 함께 표시된다.
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain(`${tarotistName} (${tarotistTitle})`);
    });
  });
});
