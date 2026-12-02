import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 여러 탭/브라우저에서 동일한 예약의 시간을 동시에 변경하는 상황을
 * 시뮬레이션한다. Postgres 는 커밋을 직렬화하고 realtime 은 커밋 순으로
 * 이벤트를 전달하므로, 마이페이지 카드는 "마지막 커밋 = 마지막 이벤트"
 * 의 값으로 수렴해야 한다. 여러 탭에서 이벤트가 인터리브되어 도착해도
 * 최종적으로는 하나의 값으로 안정화되고, 카드 개수는 1건으로 유지된다.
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
const bookingId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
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

describe("/mypage — 여러 탭 동시 예약 변경 → 최종 값 수렴", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("두 탭의 UPDATE 이벤트가 인터리브되어도 마지막 커밋 값으로 수렴한다", async () => {
    let handler: Handler | null = null;

    const initial = {
      id: bookingId,
      booking_date: "2099-07-01",
      booking_time: "09:00:00",
      status: "pending_payment",
      price: 50000,
      paid_at: null,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      tarotists: { name: tarotistName, title: tarotistTitle },
    };

    // 탭 A, 탭 B 가 각각 다른 시간으로 변경. Postgres 는 커밋을 직렬화하므로
    // 최종 커밋 = tabB2 로 가정하고, realtime 이벤트가 인터리브된 순서로 도착.
    const tabA1 = { booking_date: "2099-07-02", booking_time: "10:00:00" };
    const tabB1 = { booking_date: "2099-07-03", booking_time: "11:30:00" };
    const tabA2 = { booking_date: "2099-07-04", booking_time: "13:00:00" };
    const tabB2 = { booking_date: "2099-07-05", booking_time: "15:30:00" }; // final
    const interleaved = [tabA1, tabB1, tabA2, tabB2];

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

    // 인터리브된 UPDATE 이벤트를 순차로 발행 (커밋 순서 == 이벤트 순서).
    await act(async () => {
      for (const s of interleaved) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...s },
          old: { id: bookingId },
        });
      }
    });

    const final = tabB2;
    const intermediates = [tabA1, tabB1, tabA2];

    // 최종 커밋 값으로 수렴.
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain(formatDateForUi(final.booking_date));
      expect(text).toContain(final.booking_time.slice(0, 5));
    });

    const finalText = document.body.textContent ?? "";
    // 초기값 및 중간 탭 값은 모두 사라져 있어야 한다.
    expect(finalText).not.toContain(formatDateForUi(initial.booking_date));
    expect(finalText).not.toContain(initial.booking_time.slice(0, 5));
    for (const m of intermediates) {
      expect(finalText).not.toContain(formatDateForUi(m.booking_date));
      expect(finalText).not.toContain(m.booking_time.slice(0, 5));
    }
    // 카드 개수는 여전히 1건, 상담사 정보 유지.
    expect(finalText).toContain("예정된 상담 (1)");
    expect(finalText).toContain(tarotistName);
    expect(finalText).toContain(tarotistTitle);
  });

  it("동일 값으로의 중복 UPDATE 가 섞여도 최종 값과 카드 개수가 유지된다", async () => {
    let handler: Handler | null = null;

    const initial = {
      id: bookingId,
      booking_date: "2099-08-01",
      booking_time: "09:00:00",
      status: "pending_payment",
      price: 50000,
      paid_at: null,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      tarotists: { name: tarotistName, title: tarotistTitle },
    };

    const a = { booking_date: "2099-08-02", booking_time: "10:00:00" };
    const b = { booking_date: "2099-08-03", booking_time: "12:00:00" };
    const finalVal = { booking_date: "2099-08-04", booking_time: "14:00:00" };
    // 중복 이벤트를 섞음 (같은 탭이 재전송하거나 realtime 재구독으로 중복될 수 있음).
    const events = [a, a, b, a, b, finalVal, finalVal];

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

    await act(async () => {
      for (const s of events) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...s },
          old: { id: bookingId },
        });
      }
    });

    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain(formatDateForUi(finalVal.booking_date));
      expect(text).toContain(finalVal.booking_time.slice(0, 5));
    });

    const text = document.body.textContent ?? "";
    expect(text).not.toContain(formatDateForUi(a.booking_date));
    expect(text).not.toContain(formatDateForUi(b.booking_date));
    expect(text).toContain("예정된 상담 (1)");
  });
});
