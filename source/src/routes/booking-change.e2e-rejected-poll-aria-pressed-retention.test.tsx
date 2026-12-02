import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: pending 상태로 마운트된 페이지에서 사용자가 새 슬롯을 선택한 뒤,
 * 폴링 사이클이 여러 번 발생하고(서버는 계속 pending 을 반환) 이후
 * 서버 상태가 rejected 로 바뀌어 컴포넌트가 재렌더되는 동안에도
 * 선택된 슬롯 버튼의 aria-pressed 상태와 표시 시간 텍스트가 유지되는지 검증한다.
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
const bookingId = "abababab-abab-abab-abab-abababababab";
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
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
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
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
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

async function mount(getBooking: () => Booking) {
  vi.resetModules();
  const client = makeClient(getBooking);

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
const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const pressedSlot = () =>
  document.querySelector<HTMLButtonElement>(
    '.grid.grid-cols-3.sm\\:grid-cols-5 > button[aria-pressed="true"]',
  );

describe("/booking-change/$bookingId — E2E: rejected 폴링 사이클 동안 aria-pressed 유지", () => {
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

  it("pending 폴링 → rejected 전이 동안 선택된 슬롯의 aria-pressed 와 시간 텍스트가 유지된다", async () => {
    let current: Booking = basePending();
    await mount(() => current);
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("pending"));

    // 사용자 슬롯 선택
    await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
    const days = dayButtons();
    await act(async () => {
      days[days.length - 1].click();
    });
    await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
    await act(async () => {
      slotButtons()[0].click();
    });

    const initiallyPressed = pressedSlot();
    expect(initiallyPressed).not.toBeNull();
    const expectedTime = initiallyPressed!.textContent?.trim() ?? "";
    expect(expectedTime).toMatch(/\d{2}:\d{2}/);

    // 여러 번 pending 폴링 사이클이 일어나도 aria-pressed 유지
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      const stillPressed = pressedSlot();
      expect(stillPressed, `cycle ${i} pressed slot present`).not.toBeNull();
      expect(stillPressed!.textContent?.trim()).toBe(expectedTime);
    }

    // 서버가 rejected 로 전이 → 컴포넌트 재렌더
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

    // rejected 전이 이후에도 선택된 슬롯의 aria-pressed 와 시간 텍스트 유지
    const afterRejected = pressedSlot();
    expect(afterRejected).not.toBeNull();
    expect(afterRejected!.getAttribute("aria-pressed")).toBe("true");
    expect(afterRejected!.textContent?.trim()).toBe(expectedTime);

    // rejected 이후 추가 폴링 사이클에서도 유지
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    const finalPressed = pressedSlot();
    expect(finalPressed).not.toBeNull();
    expect(finalPressed!.getAttribute("aria-pressed")).toBe("true");
    expect(finalPressed!.textContent?.trim()).toBe(expectedTime);
  });
});
