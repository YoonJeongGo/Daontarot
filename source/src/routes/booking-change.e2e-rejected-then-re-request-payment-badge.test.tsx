import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: rejected 상태에서 사용자가 '변경 승인 다시 요청하기' 를 눌러 update(pending) 가
 * 전송된 뒤, 폴링이 pending 상태를 반영할 때:
 *  - 결제 상태 배지가 정확히 "결제 완료" 로 유지되고
 *  - 배지 텍스트가 rejected/취소됨/입금 대기 등과 섞이지 않으며
 *  - 결제 정보 섹션 내부에 '반려' 텍스트가 잔존하지 않는지 검증한다.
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
const bookingId = "bdbdbdbd-bdbd-bdbd-bdbd-bdbdbdbdbdbd";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;
type UpdateCall = { payload: Record<string, unknown> };

function baseRejected(): Booking {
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
  };
}

function makeClient(getBooking: () => Booking, updates: UpdateCall[]) {
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
  return {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: (payload: Record<string, unknown>) => {
          pendingUpdate = payload;
          return builder;
        },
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
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (pendingUpdate && table === "bookings") {
            updates.push({ payload: pendingUpdate });
            return resolve({ data: null, error: null });
          }
          const data = table === "tarotist_availability" ? availability : [];
          return resolve({ data, error: null });
        },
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

async function mount(getBooking: () => Booking, updates: UpdateCall[]) {
  vi.resetModules();
  const client = makeClient(getBooking, updates);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        return new Response("not found", { status: 404 });
      }
      const slots = [];
      for (let m = 600; m + 30 <= 720; m += 30) {
        const t = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(
          2,
          "0",
        )}`;
        slots.push({ time: t, available: true, past: false, booked: false });
      }
      return new Response(JSON.stringify({ slots }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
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
const actionBtn = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const proceedButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(
    (b) => b.textContent?.includes("변경 진행"),
  ) as HTMLButtonElement | undefined;

const paymentBadgeText = () => {
  const sections = Array.from(
    document.querySelectorAll<HTMLElement>('section[aria-live="polite"]'),
  );
  for (const sec of sections) {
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

const paymentSection = () =>
  Array.from(document.querySelectorAll<HTMLElement>('section[aria-live="polite"]')).find((s) =>
    Array.from(s.querySelectorAll("span")).some((sp) =>
      ["결제 완료", "상담 완료", "입금 확인 중", "입금 대기", "취소됨"].some(
        (label) => sp.textContent?.trim() === label,
      ),
    ),
  );

describe("/booking-change/$bookingId — E2E: 재요청 후 pending 전이 시 결제 배지 일관성", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rejected → 재요청 → pending 폴링 반영 시 결제 배지는 '결제 완료' 로 유지되고 결제 섹션에 '반려' 텍스트가 섞이지 않는다", async () => {
    let current: Booking = baseRejected();
    const updates: UpdateCall[] = [];
    await mount(() => current, updates);

    // 초기: rejected, 결제 배지는 결제 완료
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));
    expect(paymentBadgeText()).toBe("결제 완료");

    // 새 시간 선택 → 재요청
    await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
    const days = dayButtons();
    await act(async () => {
      days[days.length - 1].click();
    });
    await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
    await act(async () => {
      slotButtons()[0].click();
    });
    await act(async () => {
      actionBtn().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      agree!.click();
    });
    await act(async () => {
      proceedButton()!.click();
    });

    await waitFor(() => expect(updates.length).toBe(1));
    expect(updates[0].payload.reschedule_status).toBe("pending");
    const sentDate = String(updates[0].payload.pending_reschedule_date);
    const sentTime = String(updates[0].payload.pending_reschedule_time);

    // 서버 상태는 pending 으로 전이됨
    current = {
      ...baseRejected(),
      pending_reschedule_date: sentDate,
      pending_reschedule_time: sentTime,
      reschedule_status: "pending",
    };

    // 폴링이 pending 을 받아오는 시점을 시뮬레이션 (다시 마운트)
    cleanup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(() => current, updates);

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("pending"));

    // (1) 결제 배지가 정확히 "결제 완료"
    expect(paymentBadgeText()).toBe("결제 완료");

    // (2) 결제 정보 섹션에는 rejected/취소/입금대기/반려 텍스트가 섞이지 않는다
    const sec = paymentSection();
    expect(sec).toBeTruthy();
    const secText = sec!.textContent ?? "";
    expect(secText).toMatch(/결제 완료/);
    expect(secText).not.toMatch(/취소됨/);
    expect(secText).not.toMatch(/입금 대기/);
    expect(secText).not.toMatch(/입금 확인 중/);
    expect(secText).not.toMatch(/반려/);

    // (3) 추가 폴링 사이클 후에도 동일하게 유지
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    expect(stateEl().getAttribute("data-approval-state")).toBe("pending");
    expect(paymentBadgeText()).toBe("결제 완료");
    const secAfter = paymentSection();
    const secAfterText = secAfter?.textContent ?? "";
    expect(secAfterText).toMatch(/결제 완료/);
    expect(secAfterText).not.toMatch(/반려/);
    expect(secAfterText).not.toMatch(/취소됨/);

    // (4) pending 전이 후 '반려' 토스트가 새로 떠선 안 된다
    const errorArgs = toastError.mock.calls.map((c) => String(c[0])).join("\n");
    expect(errorArgs).not.toMatch(/반려/);
  });
});
