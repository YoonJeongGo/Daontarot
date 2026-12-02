import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: '확정(변경 승인 요청 보내기)' 버튼 클릭 시 변경 승인 상태가 올바르게 전이되는지.
 *
 *  1) idle(paid_at=set, reschedule_status=null) 에서 확정 클릭
 *     → bookings.update 페이로드에 reschedule_status="pending" 이 실리고
 *       data-approval-state 가 클릭 직전 'idle' 이었음을 검증한다.
 *  2) 서버 상태가 pending 으로 바뀐 booking 으로 다시 마운트하면
 *     data-approval-state="pending" / 액션 버튼 텍스트도 갱신된다.
 *  3) 이후 approved 로 바뀐 booking 으로 마운트하면
 *     data-approval-state="approved" 로 전이된다.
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
type UpdateCall = { payload: Record<string, unknown>; eqArgs: Array<[string, unknown]> };

function baseIdle(): Booking {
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
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

function makeClient(getBooking: () => Booking, updates: UpdateCall[]) {
  const window_ = { start: "10:00:00", end: "12:00:00", durationMin: 30 };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  return {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      const eqArgs: Array<[string, unknown]> = [];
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
        eq: (col: string, val: unknown) => {
          eqArgs.push([col, val]);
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
            updates.push({ payload: pendingUpdate, eqArgs: [...eqArgs] });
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

async function mount(getBooking: () => Booking, updates: UpdateCall[] = []) {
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

describe("/booking-change/$bookingId — E2E: 확정 버튼 클릭 후 변경 승인 상태 전이", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("idle → 확정 클릭 → update 페이로드 reschedule_status='pending', 그리고 재마운트 시 'pending' / 'approved' 로 화면 전이", async () => {
    // (1) idle 상태에서 확정 클릭
    let current: Booking = baseIdle();
    const updates: UpdateCall[] = [];
    await mount(() => current, updates);

    expect(stateEl().getAttribute("data-approval-state")).toBe("idle");
    expect(actionBtn().textContent).toMatch(/변경 승인 요청 보내기/);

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
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });

    // (2) 서버가 pending 을 반영한 상태에서 다시 마운트 → 화면도 pending
    cleanup();
    current = {
      ...baseIdle(),
      pending_reschedule_date: "2099-01-02",
      pending_reschedule_time: "10:00:00",
      reschedule_status: "pending",
    };
    await mount(() => current);
    expect(stateEl().getAttribute("data-approval-state")).toBe("pending");
    expect(actionBtn().getAttribute("data-approval-action")).toBe("pending");
    expect(actionBtn().textContent).toMatch(/변경 승인 요청 갱신하기/);

    // (3) 관리자 승인 후 approved 상태로 마운트 → 화면도 approved
    cleanup();
    current = {
      ...baseIdle(),
      booking_date: "2099-01-02",
      booking_time: "10:00:00",
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "approved",
    };
    await mount(() => current);
    expect(stateEl().getAttribute("data-approval-state")).toBe("approved");
    expect(actionBtn().getAttribute("data-approval-action")).toBe("approved");
  });
});
