import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 사용자가 '확정(변경 승인 요청 보내기)' 를 눌러 요청이 성공한 뒤,
 * 서버에서 반려되어 reschedule_status='rejected' 로 바뀌면
 * 폴링을 통해 화면의 변경 승인 상태(data-approval-state) 가 'rejected' 로 전이된다.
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
const bookingId = "fefefefe-fefe-fefe-fefe-fefefefefefe";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;
type UpdateCall = { payload: Record<string, unknown> };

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
const summaryAfterText = () =>
  (document.querySelector("[data-summary-after]")?.textContent ?? "").replace(/\s+/g, " ").trim();
const pressedSlot = () =>
  document.querySelector<HTMLButtonElement>(
    '.grid.grid-cols-3.sm\\:grid-cols-5 > button[aria-pressed="true"]',
  );

describe("/booking-change/$bookingId — E2E: 확정 성공 후 폴링으로 rejected 전이", () => {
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

  it("idle → 확정 → 서버 pending 반영 → 반려되면 data-approval-state='rejected'", async () => {
    let current: Booking = baseIdle();
    const updates: UpdateCall[] = [];
    await mount(() => current, updates);

    expect(stateEl().getAttribute("data-approval-state")).toBe("idle");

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

    // (2) 확정 → 동의 → 변경 진행
    await act(async () => {
      actionBtn().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      agree!.click();
    });

    // 확정 직후 서버 상태가 pending 으로 갱신되었다고 가정
    current = {
      ...baseIdle(),
      pending_reschedule_date: "2099-01-02",
      pending_reschedule_time: "10:00:00",
      reschedule_status: "pending",
    };
    await act(async () => {
      proceedButton()!.click();
    });

    await waitFor(() => expect(updates.length).toBe(1));
    expect(updates[0].payload.reschedule_status).toBe("pending");

    // (3) 페이지가 그대로 유지된다고 가정하기 위해 다시 마운트
    // (실제 앱에서는 navigate 후 다시 진입; 여기서는 폴링이 트리거되도록 pending 상태로 재마운트)
    cleanup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(() => current, updates);
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("pending"));

    // 재마운트 직후, pending 상태에서 사용자가 동일한 슬롯을 다시 선택해
    // 화면의 '변경 후' 와 슬롯 선택 상태를 확보한다.
    const days2 = dayButtons();
    await act(async () => {
      days2[days2.length - 1].click();
    });
    await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
    await act(async () => {
      slotButtons()[0].click();
    });
    const expectedSummary = summaryAfterText();
    const expectedTime = pressedSlot()?.textContent?.trim() ?? "";
    expect(expectedSummary).not.toMatch(/시간을 선택해 주세요/);
    expect(expectedTime).toMatch(/\d{2}:\d{2}/);

    // (4) 관리자가 반려 → 다음 폴링에서 rejected 로 갱신
    current = {
      ...baseIdle(),
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "rejected",
    };
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));
    expect(actionBtn().getAttribute("data-approval-action")).toBe("rejected");
    const errorArgs = toastError.mock.calls.map((c) => String(c[0])).join("\n");
    expect(errorArgs).toMatch(/반려/);

    // 반려 전이 이후에도 '변경 후' 요약과 선택된 슬롯이 그대로 유지되어야 한다.
    expect(summaryAfterText()).toBe(expectedSummary);
    const stillPressed = pressedSlot();
    expect(stillPressed).not.toBeNull();
    expect(stillPressed!.textContent?.trim()).toBe(expectedTime);
  });
});
