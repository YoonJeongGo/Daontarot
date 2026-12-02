import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 중복 예약이 없는 정상 흐름.
 *
 *  - pending_payment: 액션 버튼 "변경 저장" → 확인 모달 → 동의 → "변경 진행"
 *      → bookings 1회 update (reschedule_status 미설정, booking_date/time 직접 갱신)
 *      → /mypage 로 이동.
 *  - confirmed: 액션 버튼 "변경 승인 요청 보내기" → 확인 모달 → 동의 → "변경 진행"
 *      → bookings 1회 update (reschedule_status='pending', pending_reschedule_*)
 *      → /mypage 로 이동.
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
      // 충돌 없음 — 모든 슬롯이 가용.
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
  // 동의 체크박스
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
  expect(proceed!.disabled).toBe(false);
  await act(async () => {
    proceed!.click();
  });
}

describe("/booking-change/$bookingId — E2E: 중복 없음 정상 흐름 (확인 모달 → bookings update → /mypage)", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("pending_payment: 액션 버튼 클릭 → 확인 모달 → 동의/진행 시 booking_date/time 이 직접 갱신되고 /mypage 로 이동", async () => {
    const { rec } = await setup("pending_payment");
    await pickFutureDay();
    // 첫 슬롯 선택
    await act(async () => {
      slotButtons()[0].click();
    });
    const btn = actionButton();
    expect(btn.textContent?.replace(/\s+/g, "")).toContain("변경저장");
    expect(btn.disabled).toBe(false);
    await act(async () => {
      btn.click();
    });
    // AlertDialog 가 열려야 한다.
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    await openConfirmAndProceed();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    const u = rec.updates[0];
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    // 결제 전 예약은 즉시 변경 — booking_date / booking_time 이 갱신되고
    // pending_reschedule_* / reschedule_status 는 사용되지 않는다.
    expect(u.payload.booking_date).toBeTruthy();
    expect(u.payload.booking_time).toBeTruthy();
    expect(u.payload.reschedule_status ?? null).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("confirmed: 액션 버튼 클릭 → 확인 모달 → 동의/진행 시 reschedule_status='pending' 으로 저장되고 /mypage 로 이동", async () => {
    const { rec } = await setup("confirmed");
    await pickFutureDay();
    await act(async () => {
      slotButtons()[0].click();
    });
    const btn = actionButton();
    expect(btn.textContent ?? "").toMatch(/변경 승인 요청/);
    expect(btn.disabled).toBe(false);
    await act(async () => {
      btn.click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    await openConfirmAndProceed();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    const u = rec.updates[0];
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    expect(u.payload).toMatchObject({ reschedule_status: "pending" });
    expect(u.payload.pending_reschedule_date).toBeTruthy();
    expect(u.payload.pending_reschedule_time).toBeTruthy();
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });
});
