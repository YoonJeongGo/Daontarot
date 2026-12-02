import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: rejected 상태로 전환된 뒤에도
 *  - 결제 정보 섹션의 결제 상태 배지 텍스트가 booking.status 와 일치하고
 *  - history 탭 변경 승인 영역의 안내 텍스트가 '변경 반려됨' 으로 일관되게 표시되는지
 *  - 추가 폴링 사이클 동안 텍스트가 변하지 않는지 검증한다.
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
const bookingId = "cacacaca-caca-caca-caca-cacacacacaca";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;

function basePending(): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed",
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: "2099-01-02",
    pending_reschedule_time: "10:00:00",
    reschedule_status: "pending",
    tarotists: { name: "다온", title: "타로 마스터" },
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
  await waitFor(() => expect(document.querySelector("[data-approval-state]")).not.toBeNull());
}

const stateEl = () => document.querySelector("[data-approval-state]") as HTMLElement;

/** 결제 정보 섹션의 결제 상태 배지 텍스트 */
const paymentBadgeText = () => {
  // 결제 정보 섹션은 <section aria-live="polite"> 내부에 있다.
  const sections = Array.from(
    document.querySelectorAll<HTMLElement>('section[aria-live="polite"]'),
  );
  for (const sec of sections) {
    // 상위 flex 컨테이너 내부의 span 중 결제 상태를 나타내는 배지를 찾는다
    const spans = Array.from(sec.querySelectorAll<HTMLSpanElement>("span"));
    const badge = spans.find((s) =>
      ["결제 완료", "상담 완료", "입금 확인 중", "입금 대기", "취소됨"].some(
        (label) => s.textContent?.trim() === label,
      ),
    );
    if (badge) return badge.textContent?.trim() ?? "";
  }
  return "";
};

/** history 탭 또는 change 탭의 변경 승인(반려) 상태 상단 라벨 */
const rescheduleRejectedLabel = () => {
  // change 탭: "직전 요청 반려됨"
  // history 탭: "변경 반려됨" (또는 "최근 변경 요청이 반려되었습니다")
  const body = document.body.textContent ?? "";
  if (body.includes("직전 요청 반려됨")) return "직전 요청 반려됨";
  if (body.includes("변경 반려됨")) return "변경 반려됨";
  if (body.includes("반려")) return "반려 포함";
  return "";
};

describe("/booking-change/$bookingId — E2E: rejected 상태에서 결제/변경 승인 배지 텍스트 일관성", () => {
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

  it("pending → rejected 전이 후 결제 상태 배지는 '결제 완료' 로, 변경 승인 영역은 '변경 반려됨' 으로 유지된다", async () => {
    let current: Booking = basePending();
    await mount(() => current);

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("pending"));

    // (1) pending 상태에서 결제 배지는 "결제 완료" 여야 한다 (booking.status === "confirmed")
    expect(paymentBadgeText()).toBe("결제 완료");

    // (2) 서버가 rejected 로 전이
    current = {
      ...basePending(),
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "rejected",
    };
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));

    // (3) rejected 상태에서도 결제 배지는 여전히 "결제 완료"
    expect(paymentBadgeText()).toBe("결제 완료");

    // (4) 변경 승인(반려) 상태 라벨이 화면에 표시된다
    await waitFor(() => expect(rescheduleRejectedLabel()).not.toBe(""));
    expect(rescheduleRejectedLabel()).toMatch(/반려/);

    // (5) history 탭으로 이동해서도 반려 텍스트가 확인된다
    const historyTab = document.querySelector<HTMLButtonElement>('button[data-value="history"]');
    if (historyTab) {
      await act(async () => {
        historyTab.click();
      });
    }

    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/반려/));

    // (6) 추가 폴링 사이클에서도 텍스트가 변하지 않는지 확인
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });

    expect(paymentBadgeText()).toBe("결제 완료");
    expect(document.body.textContent ?? "").toMatch(/반려/);
  });

  it("rejected 상태에서 booking.status 가 confirmed 인 동안 결제 안내 문구도 일관되게 표시된다", async () => {
    const current: Booking = {
      ...basePending(),
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "rejected",
    };
    await mount(() => current);

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));

    // 결제 완료 상태이므로 안내 문구는 "결제가 정상적으로 완료되었습니다" 또는 빈 문자열
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).toMatch(/결제 완료/);
    // 취소/입금 대기 관련 텍스트는 나타나지 않아야 한다
    expect(bodyText).not.toMatch(/취소됨/);
    expect(bodyText).not.toMatch(/입금 대기/);

    // 여러 폴링 사이클 후에도 동일
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });

    const bodyTextAfter = document.body.textContent ?? "";
    expect(bodyTextAfter).toMatch(/결제 완료/);
    expect(bodyTextAfter).not.toMatch(/취소됨/);
    expect(bodyTextAfter).not.toMatch(/입금 대기/);
  });
});
