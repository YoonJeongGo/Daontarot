import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 예약 시간을 연속으로 여러 번 변경했을 때, 마이페이지 카드가
 * 중간 값이 아닌 "마지막 UPDATE" 값으로만 정확히 표시되는지 검증한다.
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
const tarotistName = "다온";
const tarotistTitle = "타로 마스터";

type Handler = (payload: unknown) => void;

function makeClient(opts: {
  initialBookings: Array<Record<string, unknown>>;
  captureHandler: (h: Handler) => void;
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

function formatDateForUi(d: string) {
  const dt = new Date(d);
  const day = ["일", "월", "화", "수", "목", "금", "토"][dt.getDay()];
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${day})`;
}

describe("/mypage — booking-change 연속 UPDATE, 마지막 값만 반영", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("여러 번 연속 UPDATE 후 마지막 날짜/시간만 표시되고 중간 값은 남지 않는다", async () => {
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
      tarotists: { name: tarotistName, title: tarotistTitle },
    };

    const steps = [
      { booking_date: "2099-06-02", booking_time: "11:00:00" },
      { booking_date: "2099-06-03", booking_time: "12:30:00" },
      { booking_date: "2099-06-05", booking_time: "14:00:00" },
      { booking_date: "2099-06-07", booking_time: "16:30:00" },
      { booking_date: "2099-06-09", booking_time: "18:00:00" }, // 마지막 값
    ];

    vi.resetModules();
    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeClient({
        initialBookings: [initial],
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

    await waitFor(() => {
      expect(document.body.textContent ?? "").toContain("예정된 상담 (1)");
    });
    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    // 연속으로 UPDATE 이벤트 발행.
    await act(async () => {
      for (const s of steps) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...s },
          old: { id: bookingId },
        });
      }
    });

    const last = steps[steps.length - 1];
    const middles = steps.slice(0, -1);

    // 마지막 값이 표시된다.
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain(formatDateForUi(last.booking_date));
      expect(text).toContain(last.booking_time.slice(0, 5));
    });

    const finalText = document.body.textContent ?? "";
    // 초기값, 중간값은 모두 사라져 있어야 한다.
    expect(finalText).not.toContain(formatDateForUi(initial.booking_date));
    expect(finalText).not.toContain(initial.booking_time.slice(0, 5));
    for (const m of middles) {
      expect(finalText).not.toContain(formatDateForUi(m.booking_date));
      expect(finalText).not.toContain(m.booking_time.slice(0, 5));
    }
    // 카드 개수는 여전히 1건.
    expect(finalText).toContain("예정된 상담 (1)");
    expect(finalText).toContain(tarotistName);
  });
});
