import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 중복 예약(서버 booked=true) 이 선택 시간대를 점유하는 동안
 *
 *  - 결제 전(pending_payment) 예약: 액션 버튼 라벨이 "변경 저장" 이고 disabled.
 *  - 결제 완료(confirmed) 예약: 액션 버튼 라벨이 "변경 승인 요청 보내기" 등 변경 승인 라벨이며 disabled.
 *
 * 두 경우 모두:
 *  1) 액션 버튼이 disabled(=결제/저장 진행이 시각적으로도 봉쇄)
 *  2) disabled 상태로 강제 클릭해도 — 변경 확인 모달이 열리지 않고
 *  3) bookings update 가 발생하지 않으며
 *  4) /mypage 로 페이지 이동도 일어나지 않는다.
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
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
          if (pendingUpdate) {
            rec.updates.push({ table, payload: pendingUpdate, id: pendingEqId });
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

async function setup(opts: { status: "pending_payment" | "confirmed"; bookedTimes: string[] }) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const window_ = { start: "10:00:00", end: "11:00:00", durationMin: 30 };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const rec: Recorder = { updates: [] };
  const client = makeClient(makeBooking(opts.status), availability, rec);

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
      const booked = opts.bookedTimes.includes(t);
      slots.push({ time: t, available: !booked, past: false, booked });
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
const confirmDialog = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null;

async function pickFutureDay() {
  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  const days = dayButtons();
  await act(async () => {
    days[days.length - 1].click();
  });
  await waitFor(() => {
    const ready =
      slotButtons().length > 0 ||
      /이 날짜에 예약 가능한 시간이 없습니다/.test(document.body.textContent ?? "");
    if (!ready) throw new Error("not ready");
  });
}

describe("/booking-change/$bookingId — E2E: 중복 예약 동안 결제/저장 버튼 비활성 + 클릭 차단", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("결제 전(pending_payment): '변경 저장' 버튼이 disabled, 강제 클릭해도 모달 미오픈/업데이트 미발생", async () => {
    const { rec } = await setup({
      status: "pending_payment",
      bookedTimes: ["10:00", "10:30"],
    });
    await pickFutureDay();

    const btn = actionButton();
    expect(btn.textContent?.replace(/\s+/g, "")).toContain("변경저장");
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-approval-action")).toBe("none");

    // disabled 상태에서 강제 클릭 시도 — 확인 모달이 열리면 안 된다.
    await act(async () => {
      btn.click();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmDialog()).toBeNull();
    expect(rec.updates.length).toBe(0);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("결제 완료(confirmed): 변경 승인 요청 라벨 버튼이 disabled, 강제 클릭해도 모달 미오픈/업데이트 미발생", async () => {
    const { rec } = await setup({
      status: "confirmed",
      bookedTimes: ["10:00", "10:30"],
    });
    await pickFutureDay();

    const btn = actionButton();
    // 결제 완료된 첫 요청은 'idle' 상태 → "변경 승인 요청 보내기" 라벨.
    expect(btn.getAttribute("data-approval-action")).toBe("idle");
    expect(btn.textContent ?? "").toMatch(/변경 승인 요청/);
    expect(btn.disabled).toBe(true);

    await act(async () => {
      btn.click();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmDialog()).toBeNull();
    expect(rec.updates.length).toBe(0);
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});
