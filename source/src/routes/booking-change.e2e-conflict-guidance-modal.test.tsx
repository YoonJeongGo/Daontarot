import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 중복 예약 상태에서 사용자가 결제/저장 버튼을 누르려고 할 때
 *
 *  1) 안내 문구가 변경 승인 상태(approvalState)에 맞게 정확히 노출된다
 *     - 결제 전: "변경 저장" + 즉시 반영 안내
 *     - 결제 완료(첫 요청, idle): "변경 승인 요청 보내기" + 24시간 이내 처리 안내
 *  2) 가용 슬롯이 모두 충돌이면 "이 날짜에 예약 가능한 시간이 없습니다" 안내가 보인다
 *  3) "예약 가능 시간만 보기"를 해제하면 충돌 슬롯이 disabled + line-through +
 *     title="이미 예약된 시간입니다" 로 노출된다
 *  4) 액션 버튼이 disabled 이며 강제 click 으로도 변경 확인 모달이 열리지 않는다
 *     (사용자가 약관 동의 후 "변경 진행"을 누를 수 있는 진입점 자체가 막힘)
 *  5) bookings UPDATE 가 발생하지 않고 /mypage 로 navigate 도 일어나지 않는다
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
const approvalGuidance = () => document.querySelector("[data-approval-state]") as HTMLElement;
const confirmDialog = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null;
const showAllSlotsCheckbox = () =>
  Array.from(document.querySelectorAll<HTMLInputElement>("input[type='checkbox']")).find((i) =>
    /예약 가능 시간만/.test(i.parentElement?.textContent ?? ""),
  )!;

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

describe("/booking-change/$bookingId — E2E: 중복 예약 시 안내 문구/모달 노출 + 결제·저장 동작 차단", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("결제 전(pending_payment): 'none' 안내 문구 노출 + '예약 가능한 시간 없음' 안내 + 충돌 슬롯 title 확인 + 모달 미오픈/업데이트 미발생", async () => {
    const { rec } = await setup({
      status: "pending_payment",
      bookedTimes: ["10:00", "10:30"],
    });
    await pickFutureDay();

    // (1) 결제 전 안내 문구는 'none' 상태이며 즉시 반영 메시지가 노출된다.
    const guidance = approvalGuidance();
    expect(guidance.getAttribute("data-approval-state")).toBe("none");
    expect(guidance.textContent ?? "").toMatch(/24시간 전까지/);
    expect(guidance.textContent ?? "").toMatch(/변경 즉시 새 시간으로 적용/);

    // (2) 가용 슬롯이 0개 → 빈 슬롯 안내가 보인다.
    expect(slotButtons().length).toBe(0);
    expect(document.body.textContent).toMatch(/이 날짜에 예약 가능한 시간이 없습니다/);

    // (3) 체크 해제 → 충돌 슬롯이 노출되며 title="이미 예약된 시간입니다".
    await act(async () => {
      showAllSlotsCheckbox().click();
    });
    await waitFor(() => expect(slotButtons().length).toBe(2));
    for (const b of slotButtons()) {
      expect(b.disabled).toBe(true);
      expect(b.getAttribute("title")).toBe("이미 예약된 시간입니다");
    }

    // (4) 액션 버튼은 "변경 저장" 라벨 + disabled, 강제 클릭해도 확인 모달이 열리지 않는다.
    const btn = actionButton();
    expect(btn.textContent?.replace(/\s+/g, "")).toContain("변경저장");
    expect(btn.disabled).toBe(true);
    await act(async () => {
      btn.click();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmDialog()).toBeNull();

    // (5) 충돌 슬롯 강제 클릭 → 선택되지 않고 update/navigate 모두 미발생.
    await act(async () => {
      slotButtons()[0].click();
    });
    expect(slotButtons().every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(rec.updates.length).toBe(0);
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("결제 완료(confirmed): 'idle' 안내 문구(관리자 변경 승인 필요) 노출 + 변경 승인 요청 버튼 disabled + 모달 미오픈/업데이트 미발생", async () => {
    const { rec } = await setup({
      status: "confirmed",
      bookedTimes: ["10:00", "10:30"],
    });
    await pickFutureDay();

    // (1) 결제 완료 첫 요청 → idle 안내 문구.
    const guidance = approvalGuidance();
    expect(guidance.getAttribute("data-approval-state")).toBe("idle");
    expect(guidance.textContent ?? "").toMatch(/관리자의 변경 승인이 필요합니다/);
    expect(guidance.textContent ?? "").toMatch(/처리 상태는 이 화면에서 확인/);
    expect(guidance.textContent ?? "").not.toMatch(/24시간 이내 처리/);

    // (2) 액션 버튼은 "변경 승인 요청 보내기" + disabled.
    const btn = actionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("idle");
    expect(btn.textContent ?? "").toMatch(/변경 승인 요청 보내기/);
    expect(btn.disabled).toBe(true);

    // (3) 강제 클릭해도 변경 확인 모달이 열리지 않는다.
    await act(async () => {
      btn.click();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(confirmDialog()).toBeNull();

    // (4) 체크 해제 후 충돌 슬롯 노출 + 강제 클릭은 무시된다.
    await act(async () => {
      showAllSlotsCheckbox().click();
    });
    await waitFor(() => expect(slotButtons().length).toBe(2));
    for (const b of slotButtons()) {
      expect(b.disabled).toBe(true);
      expect(b.className).toMatch(/line-through/);
      expect(b.getAttribute("title")).toBe("이미 예약된 시간입니다");
    }
    await act(async () => {
      slotButtons()[0].click();
    });
    expect(slotButtons().every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);

    // (5) 결과: bookings update 미발생, /mypage navigate 미발생, 에러 토스트도 노출되지 않는다.
    expect(rec.updates.length).toBe(0);
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
});
