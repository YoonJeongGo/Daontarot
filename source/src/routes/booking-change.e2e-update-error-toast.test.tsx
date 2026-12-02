import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 결제/저장 진행 중 bookings 업데이트가 실패(에러)하는 경우.
 *
 *  - pending_payment / confirmed 모두: 확인 모달 → 동의 → "변경 진행"
 *      → bookings.update 가 error 를 반환하면
 *        toast.error("변경에 실패했어요") 가 호출되고
 *        navigate({ to: "/mypage" }) 는 호출되지 않아야 한다.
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
const bookingId = "66666666-6666-6666-6666-666666666666";
const tarotistId = "11111111-1111-1111-1111-111111111111";

function makeBooking(status: "pending_payment" | "confirmed") {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status,
    paid_at: status === "confirmed" ? "2026-05-01T00:00:00Z" : null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

type Recorder = {
  updates: Array<{ table: string; payload: Record<string, unknown>; id?: string }>;
};
type Slot = { time: string; available: boolean; past: boolean; booked: boolean };

function makeClient(
  booking: Record<string, unknown>,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
  rec: Recorder,
) {
  return {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      let pendingEqId: string | undefined;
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
        eq: (col: string, val: string) => {
          if (col === "id") pendingEqId = val;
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
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (pendingUpdate) {
            rec.updates.push({ table, payload: pendingUpdate, id: pendingEqId });
            // bookings 업데이트는 항상 에러를 반환하도록 시뮬레이션
            if (table === "bookings") {
              return resolve({
                data: null,
                error: { code: "PGRST500", message: "simulated update failure" },
              });
            }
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

async function setup(status: "pending_payment" | "confirmed") {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const window_ = { start: "10:00:00", end: "12:00:00", durationMin: 30 };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const rec: Recorder = { updates: [] };
  const client = makeClient(makeBooking(status), availability, rec);

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (!url.includes("/api/public/available-slots")) {
      return new Response("not found", { status: 404 });
    }
    const slots: Slot[] = [];
    const [sh, sm] = window_.start.split(":").map(Number);
    const [eh, em] = window_.end.split(":").map(Number);
    for (
      let cur = sh * 60 + sm;
      cur + window_.durationMin <= eh * 60 + em;
      cur += window_.durationMin
    ) {
      const t = `${String(Math.floor(cur / 60)).padStart(2, "0")}:${String(cur % 60).padStart(
        2,
        "0",
      )}`;
      slots.push({ time: t, available: true, past: false, booked: false });
    }
    return new Response(JSON.stringify({ slots }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);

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
  await waitFor(() => expect(document.querySelector("[data-approval-action]")).not.toBeNull());
  return { rec };
}

const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const actionButton = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;

async function pickFutureDay() {
  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  const days = dayButtons();
  await act(async () => {
    days[days.length - 1].click();
  });
  await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
}

async function openConfirmAndProceed() {
  const agree = await waitFor(() => {
    const cb = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    if (!cb) throw new Error("no agree checkbox");
    return cb;
  });
  await act(async () => {
    agree.click();
  });
  const proceed = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
    b.textContent?.includes("변경 진행"),
  );
  expect(proceed).toBeTruthy();
  await act(async () => {
    proceed!.click();
  });
}

describe("/booking-change/$bookingId — E2E: bookings update 실패 시 에러 토스트, 네비게이션 차단", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("pending_payment: update 에러 → 실패 토스트 노출, /mypage 로 이동하지 않음", async () => {
    const { rec } = await setup("pending_payment");
    await pickFutureDay();
    await act(async () => {
      slotButtons()[0].click();
    });
    await act(async () => {
      actionButton().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    await openConfirmAndProceed();
    // bookings.update 는 1회 시도되었지만 에러를 반환했다.
    await waitFor(() => expect(rec.updates.length).toBe(1));
    expect(rec.updates[0].table).toBe("bookings");
    // 에러 토스트가 노출되어야 한다.
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const errMsgs = toastError.mock.calls.map((c) => String(c[0] ?? ""));
    expect(errMsgs.some((m) => m.includes("변경에 실패"))).toBe(true);
    // 성공 토스트와 네비게이션은 발생하지 않아야 한다.
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("confirmed: update 에러 → 실패 토스트 노출, /mypage 로 이동하지 않음", async () => {
    const { rec } = await setup("confirmed");
    await pickFutureDay();
    await act(async () => {
      slotButtons()[0].click();
    });
    await act(async () => {
      actionButton().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    await openConfirmAndProceed();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    expect(rec.updates[0].table).toBe("bookings");
    expect(rec.updates[0].payload).toMatchObject({ reschedule_status: "pending" });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const errMsgs = toastError.mock.calls.map((c) => String(c[0] ?? ""));
    expect(errMsgs.some((m) => m.includes("변경에 실패"))).toBe(true);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalledWith({ to: "/mypage" });
  });
});
