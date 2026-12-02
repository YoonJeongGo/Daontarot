import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 관리자 화면(app_settings.consultation_priority_policy)에서 상담 우선순위를
 * 바꾸면, /mypage 의 결제/취소 실시간 이벤트 처리가 즉시 새 정책대로
 * 반영되는지 검증한다.
 *
 * 실제 정책은 서버(bookings 커밋 순서)가 강제하므로, 관리자 설정 변경 =
 * "이후 도착하는 이벤트 시퀀스의 최종 승자가 새 정책에 맞게 바뀐다"로
 * 시뮬레이션한다. 즉,
 *   - policy=cancel-wins 상태에서는 결제 이벤트 이후 취소 커밋이 마지막으로
 *     도착 → 카드가 '취소'로 수렴
 *   - 관리자에서 policy=paid-wins 로 저장 즉시, 다음 인터리브에서는
 *     취소 이벤트 이후 결제 커밋이 마지막으로 도착 → 같은 예약이
 *     '예약 확정' 으로 수렴
 *
 * 이 테스트는 한 세션 안에서 두 정책 간 전환을 연속으로 수행해,
 * 정책 변경이 이후 이벤트 처리와 카드 상태에 "즉시" 반영됨을 확인한다.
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

const userId = "88888888-8888-8888-8888-888888888888";
const bookingId = "abababab-abab-abab-abab-abababababab";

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

/**
 * 관리자에서 저장된 현재 정책(currentPolicy)에 맞춰, 결제/취소 이벤트를
 * 인터리브한 뒤 정책 승자를 마지막에 커밋한 시퀀스를 생성한다.
 */
function eventsUnderCurrentPolicy(): Array<Record<string, unknown>> {
  const interleaved = [paidPatch, cancelPatch, paidPatch, cancelPatch];
  const winner = currentPolicy === "cancel-wins" ? cancelPatch : paidPatch;
  return [...interleaved, winner];
}

describe("/mypage — 관리자 상담 우선순위 변경 시 즉시 반영", () => {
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

  async function deliverCurrentPolicyEvents() {
    await act(async () => {
      for (const patch of eventsUnderCurrentPolicy()) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...patch },
          old: { id: bookingId },
        });
      }
    });
  }

  /** 관리자 저장 시뮬레이션: app_settings.consultation_priority_policy 값 변경 */
  function adminSavePolicy(next: Policy) {
    currentPolicy = next;
  }

  it("cancel-wins → paid-wins 로 바꾸면 이후 이벤트가 즉시 '예약 확정'으로 수렴한다", async () => {
    adminSavePolicy("cancel-wins");
    await mount();

    // 1) 현재 정책(cancel-wins) 하에서 인터리브 이벤트가 취소로 수렴
    await deliverCurrentPolicyEvents();
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });

    // 2) 관리자에서 paid-wins 로 변경 후 이어지는 이벤트는 결제 확정으로 수렴
    adminSavePolicy("paid-wins");
    await deliverCurrentPolicyEvents();
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("예약 확정");
      expect(t).not.toContain("지난 상담");
    });
  });

  it("paid-wins → cancel-wins 로 바꾸면 이후 이벤트가 즉시 '취소'로 수렴한다", async () => {
    adminSavePolicy("paid-wins");
    await mount();

    await deliverCurrentPolicyEvents();
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain("예약 확정");
      expect(t).not.toContain("지난 상담");
    });

    adminSavePolicy("cancel-wins");
    await deliverCurrentPolicyEvents();
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (0)");
      expect(t).toContain("지난 상담");
      expect(t).toContain("취소");
      expect(t).not.toContain("예약 확정");
    });
  });
});
