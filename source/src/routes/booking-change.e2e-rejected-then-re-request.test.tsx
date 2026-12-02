import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 변경 승인 요청이 반려된(rejected) 상태에서 사용자가 새 시간을 선택해
 * 다시 변경 승인(반려) 요청을 보냈을 때, 업데이트 페이로드가 pending 으로
 * 전송되고 폴링 후 화면의 변경 승인 상태(data-approval-state)가
 * 'rejected' → 'pending' 으로 전이되는지 검증한다.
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

describe("/booking-change/$bookingId — E2E: rejected 상태에서 재요청 후 pending 전이", () => {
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

  it("rejected → 새 시간 선택 → '변경 승인 다시 요청하기' → update(pending) → 폴링으로 pending 반영", async () => {
    let current: Booking = baseRejected();
    const updates: UpdateCall[] = [];
    await mount(() => current, updates);

    // 초기 상태가 rejected 로 렌더되는지 확인
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));
    expect(actionBtn().getAttribute("data-approval-action")).toBe("rejected");
    expect(actionBtn().textContent ?? "").toMatch(/변경 승인 다시 요청하기/);

    // (1) 새 시간 선택
    await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
    const days = dayButtons();
    await act(async () => {
      days[days.length - 1].click();
    });
    await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
    await act(async () => {
      slotButtons()[0].click();
    });

    // (2) 재요청 버튼 → 동의 → 변경 진행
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

    // (3) 업데이트 페이로드가 pending 으로 전송됐는지
    await waitFor(() => expect(updates.length).toBe(1));
    expect(updates[0].payload.reschedule_status).toBe("pending");
    const sentDate = String(updates[0].payload.pending_reschedule_date);
    const sentTime = String(updates[0].payload.pending_reschedule_time);
    expect(sentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sentTime).toMatch(/^\d{2}:\d{2}/);

    // 재요청 직후 서버 상태는 pending 으로 갱신되었다고 가정
    current = {
      ...baseRejected(),
      pending_reschedule_date: sentDate,
      pending_reschedule_time: sentTime,
      reschedule_status: "pending",
    };

    // (4) 폴링이 다음 booking 을 받을 때 화면 상태가 pending 으로 전이되도록
    // fake timer 로 다시 마운트해 검증한다. (실제 앱은 동일 페이지에서 폴링)
    cleanup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(() => current, updates);

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("pending"));
    expect(actionBtn().getAttribute("data-approval-action")).toBe("pending");
    expect(actionBtn().textContent ?? "").toMatch(/변경 승인 요청 갱신하기/);

    // 폴링이 한 번 더 돌아도 상태가 유지되어야 한다 (rejected 로 되돌아가지 않음)
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(stateEl().getAttribute("data-approval-state")).toBe("pending");

    // 반려 에러 토스트가 새로 떠선 안 된다 (이미 rejected → pending 전이 후)
    const errorArgs = toastError.mock.calls.map((c) => String(c[0])).join("\n");
    expect(errorArgs).not.toMatch(/반려/);
  });
});
