import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: paid_at=set & status=confirmed 인 예약에서 변경 승인 요청 CTA 클릭 시
 *  - bookings.update 가 정확히 1회 호출되며
 *  - eq("id", _) 의 인자로 현재 booking.id 만 전달되고
 *  - update 페이로드가 변경 승인 요청 형태(reschedule_status="pending" 등)인지 검증한다.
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
const bookingId = "88888888-8888-8888-8888-888888888888";
const otherBookingId = "99999999-9999-9999-9999-999999999999";
const tarotistId = "11111111-1111-1111-1111-111111111111";

function makeBooking() {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed" as const,
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

type Slot = { time: string; available: boolean; past: boolean; booked: boolean };

type UpdateCall = {
  payload: Record<string, unknown>;
  eqArgs: Array<[string, unknown]>;
};

function makeClient(
  booking: Record<string, unknown>,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
  updates: UpdateCall[],
) {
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
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? booking : null,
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

async function setup() {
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
  const updates: UpdateCall[] = [];
  const client = makeClient(makeBooking(), availability, updates);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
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
  await waitFor(() => expect(document.querySelector("[data-approval-action]")).not.toBeNull());
  return { updates };
}

const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const actionButton = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const proceedButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(
    (b) => b.textContent?.includes("변경 진행"),
  ) as HTMLButtonElement | undefined;

describe("/booking-change/$bookingId — E2E: 변경 승인 요청 RPC/서버 호출", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("paid_at=set + confirmed: 변경 승인 요청 CTA 클릭 → bookings.update 1회, eq(id, bookingId), reschedule 페이로드", async () => {
    const { updates } = await setup();

    const cta = actionButton();
    expect(cta.getAttribute("data-approval-action")).toBe("idle");
    expect(cta.textContent).toMatch(/변경 승인 요청 보내기/);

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
      actionButton().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      agree!.click();
    });
    const proceed = proceedButton()!;
    expect(proceed.disabled).toBe(false);
    await act(async () => {
      proceed.click();
    });
    await waitFor(() => expect(updates.length).toBe(1));

    expect(updates).toHaveLength(1);

    const idEqs = updates[0].eqArgs.filter(([col]) => col === "id");
    expect(idEqs).toHaveLength(1);
    expect(idEqs[0][1]).toBe(bookingId);
    expect(idEqs[0][1]).not.toBe(otherBookingId);

    const payload = updates[0].payload;
    expect(payload.reschedule_status).toBe("pending");
    expect(typeof payload.pending_reschedule_date).toBe("string");
    expect(typeof payload.pending_reschedule_time).toBe("string");
    expect(typeof payload.reschedule_requested_at).toBe("string");
    expect(payload.booking_date).toBeUndefined();
    expect(payload.booking_time).toBeUndefined();

    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });
});
