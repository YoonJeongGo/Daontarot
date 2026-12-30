import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: reschedule_status='rejected' 인 booking 에서 booking.status 가
 * confirmed/completed/cancelled/pending_payment 로 달라질 때의 표시
 * 우선순위를 검증한다.
 *
 *  - 결제 상태 배지는 항상 booking.status 기반으로 우선 표시된다
 *    (rejected 가 결제 텍스트를 덮어쓰지 않는다).
 *  - 변경 승인(반려) 라벨은 변경 승인가 필요한 경우(status==='confirmed') 에만
 *    함께 노출되고, 그 외 상태(completed/cancelled/pending_payment)에서는
 *    변경 승인 영역이 'none' 으로 비활성화되어 반려 안내가 노출되지 않는다.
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

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "dededede-dede-dede-dede-dededededede";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;

function baseRejected(overrides: Booking = {}): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed",
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: "rejected",
    tarotists: { name: "다온", title: "타로 마스터" },
    ...overrides,
  };
}

function makeClient(getBooking: () => Booking) {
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
        maybeSingle: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) =>
          resolve({ data: [], error: null }),
      });
      return builder;
    },
    rpc: async () => ({ data: [], error: null }),
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
    },
  };
}

const navigateSpy = vi.fn();

async function mount(getBooking: () => Booking) {
  vi.resetModules();
  const client = makeClient(getBooking);

  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ slots: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );

  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({ tab: "change" });
    return {
      ...mod,
      useNavigate: () => navigateSpy,
      useParams: () => ({ bookingId }),
    };
  });

  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() =>
    expect(document.body.textContent ?? "").toMatch(
      /다온|입금 확인 중에는 예약을 변경할 수 없어요/,
    ),
  );
}

const stateEl = () => document.querySelector("[data-approval-state]") as HTMLElement;

const paymentBadgeText = () => {
  const sections = Array.from(
    document.querySelectorAll<HTMLElement>('section[aria-live="polite"]'),
  );
  const labels = ["결제 완료", "상담 완료", "입금 확인 중", "입금 대기", "취소됨"];
  for (const sec of sections) {
    const spans = Array.from(sec.querySelectorAll<HTMLSpanElement>("span"));
    const badge = spans.find((s) => labels.some((label) => s.textContent?.trim() === label));
    if (badge) return badge.textContent?.trim() ?? "";
  }
  return "";
};

const hasRejectedLabel = () => (document.body.textContent ?? "").includes("반려");

describe("/booking-change/$bookingId — E2E: rejected 상태 + booking.status 매트릭스에서 결제 배지 우선순위", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const cases: Array<{
    name: string;
    overrides: Booking;
    expectedBadge: string;
    forbiddenBadges: string[];
    canChange: boolean;
    expectedApprovalState: "rejected" | "none";
    rejectedLabelVisible: boolean;
  }> = [
    {
      name: "confirmed → 결제 완료",
      overrides: { status: "confirmed", paid_at: "2026-05-02T00:00:00Z" },
      expectedBadge: "결제 완료",
      forbiddenBadges: ["상담 완료", "취소됨", "입금 대기", "입금 확인 중"],
      canChange: true,
      expectedApprovalState: "rejected",
      rejectedLabelVisible: true,
    },
    {
      name: "completed → 상담 완료",
      overrides: { status: "completed", paid_at: "2026-05-02T00:00:00Z" },
      expectedBadge: "상담 완료",
      forbiddenBadges: ["결제 완료", "취소됨", "입금 대기", "입금 확인 중"],
      canChange: false,
      expectedApprovalState: "none",
      rejectedLabelVisible: false,
    },
    {
      name: "cancelled → 취소됨",
      overrides: { status: "cancelled", paid_at: "2026-05-02T00:00:00Z" },
      expectedBadge: "취소됨",
      forbiddenBadges: ["결제 완료", "상담 완료", "입금 대기", "입금 확인 중"],
      canChange: false,
      expectedApprovalState: "none",
      rejectedLabelVisible: false,
    },
    {
      name: "pending_payment + paid_at=null → 입금 대기",
      overrides: { status: "pending_payment", paid_at: null },
      expectedBadge: "입금 대기",
      forbiddenBadges: ["결제 완료", "상담 완료", "취소됨", "입금 확인 중"],
      canChange: true,
      expectedApprovalState: "none",
      // pending_payment 는 canChange=true 이므로 change 탭의 반려 배너가 표시된다
      rejectedLabelVisible: true,
    },
  ];

  it.each([
    { paid_at: "2026-05-02T00:00:00Z" },
    { paid_at: null, deposit_reported_at: "2026-05-02T00:00:00Z" },
  ])("입금 확인 중에는 반려된 변경 요청도 재신청할 수 없다 %j", async (overrides) => {
    await mount(() => baseRejected({ ...overrides, status: "pending_payment" }));
    for (const elapsed of [0, 15000]) {
      await act(async () => {
        vi.advanceTimersByTime(elapsed);
      });
      expect(document.body.textContent).toContain("입금 확인 중에는 예약을 변경할 수 없어요");
      expect(document.body.textContent).toContain("다시 이체하지 마세요");
      expect(document.body.textContent).not.toContain("결제 완료");
      expect(hasRejectedLabel()).toBe(false);
      expect(stateEl()).toBeNull();
    }
  });

  for (const c of cases) {
    it(`rejected 상태 + ${c.name}: 결제 배지 우선순위와 반려 라벨 가시성`, async () => {
      await mount(() => baseRejected(c.overrides));

      if (c.canChange) {
        await waitFor(() =>
          expect(stateEl().getAttribute("data-approval-state")).toBe(c.expectedApprovalState),
        );
      } else {
        // 변경 불가 예약은 변경 승인 UI 자체가 렌더되지 않고 안내 박스가 표시된다
        await waitFor(() =>
          expect(document.body.textContent ?? "").toMatch(/변경할 수 없는 예약입니다/),
        );
        expect(document.querySelector("[data-approval-state]")).toBeNull();
      }

      // 결제 배지는 booking.status 기준 우선순위로 표시
      expect(paymentBadgeText()).toBe(c.expectedBadge);
      for (const f of c.forbiddenBadges) {
        expect(paymentBadgeText()).not.toBe(f);
      }

      // 반려 라벨 가시성: canChange=true 인 동안 change 탭에 반려 배너가 노출되고,
      // 변경 불가 상태에서는 변경 승인/반려 안내가 사라진다.
      expect(hasRejectedLabel()).toBe(c.rejectedLabelVisible);

      // 추가 폴링 사이클 후에도 우선순위가 변하지 않는다
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(paymentBadgeText()).toBe(c.expectedBadge);
      expect(hasRejectedLabel()).toBe(c.rejectedLabelVisible);
      if (c.canChange) {
        expect(stateEl().getAttribute("data-approval-state")).toBe(c.expectedApprovalState);
      } else {
        expect(document.querySelector("[data-approval-state]")).toBeNull();
      }
    });
  }
});
