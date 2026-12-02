import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 상담 시간 변경 UI(=booking-change)에서 예약 시간이 수정되면
 * bookings 테이블에 UPDATE 이벤트가 발생한다. 이 때 마이페이지는
 * 다시 조회하지 않고도 실시간 UPDATE payload 만으로 예약 카드의
 * 날짜/시간을 즉시 갱신해야 한다.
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

const userId = "55555555-5555-5555-5555-555555555555";
const bookingId = "88888888-8888-8888-8888-888888888888";
const tarotistName = "다온";
const tarotistTitle = "타로 마스터";

const originalDate = "2099-05-10"; // 원 예약 날짜
const originalTime = "13:00:00";
const updatedDate = "2099-05-12"; // 변경 후 예약 날짜
const updatedTime = "15:30:00";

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

describe("/mypage — booking-change UPDATE 실시간 반영", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("bookings UPDATE 이벤트가 오면 카드의 날짜/시간이 즉시 갱신된다", async () => {
    let handler: Handler | null = null;

    const initialBooking = {
      id: bookingId,
      booking_date: originalDate,
      booking_time: originalTime,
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
        initialBookings: [initialBooking],
        captureHandler: (h) => {
          // bookings 채널 핸들러만 캡처(첫 호출은 notifications).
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

    // 최초에는 원 예약 날짜/시간이 표시된다.
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain("예정된 상담 (1)");
      expect(text).toContain(formatDateForUi(originalDate));
      expect(text).toContain(originalTime.slice(0, 5));
    });

    await waitFor(() => {
      expect(handler).toBeTruthy();
    });

    // booking-change 화면에서 시간을 저장한 상황을 시뮬레이션.
    handler!({
      eventType: "UPDATE",
      new: {
        ...initialBooking,
        booking_date: updatedDate,
        booking_time: updatedTime,
      },
      old: { id: bookingId },
    });

    // 카드가 즉시 새 날짜/시간으로 갱신되고, 이전 값은 사라진다.
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain(formatDateForUi(updatedDate));
      expect(text).toContain(updatedTime.slice(0, 5));
      expect(text).not.toContain(formatDateForUi(originalDate));
      expect(text).not.toContain(originalTime.slice(0, 5));
    });

    // 상담사명/타이틀은 그대로 유지되어야 한다.
    const finalText = document.body.textContent ?? "";
    expect(finalText).toContain(tarotistName);
    expect(finalText).toContain(tarotistTitle);
    // 카드 개수는 여전히 1건.
    expect(finalText).toContain("예정된 상담 (1)");
  });
});
