import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 상담시간 변경 — 선택한 시간에 중복 예약(서버 booked=true) 이 있을 때
 *
 *  1) "예약 가능 시간만 보기" 체크 해제 시 충돌 슬롯이 노출되되
 *     disabled + line-through + title="이미 예약된 시간입니다" 로
 *     명확한 충돌 UI 가 보인다.
 *  2) 충돌 슬롯 클릭은 무시되어 선택 상태가 바뀌지 않는다.
 *  3) 가용시간대 안 모든 슬롯이 충돌일 때는 액션 버튼이 disabled 가 되어
 *     결제/저장 진행이 봉쇄되고, 강제 클릭해도 bookings update 가 발생하지 않는다.
 *  4) 일부만 충돌일 때는 자동으로 다른 가용 슬롯이 선택되고, 충돌 슬롯은
 *     계속 잠긴 상태로 남는다.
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

const baseBooking = {
  id: bookingId,
  user_id: userId,
  tarotist_id: tarotistId,
  booking_date: "2099-01-01",
  booking_time: "13:00:00",
  status: "confirmed" as const,
  paid_at: "2026-05-01T00:00:00Z",
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  reschedule_status: null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

type Recorder = {
  updates: Array<{ table: string; payload: Record<string, unknown>; id?: string }>;
};
type Slot = { time: string; available: boolean; past: boolean; booked: boolean };

function makeClient(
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
          data: table === "bookings" ? baseBooking : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? baseBooking : null,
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

type SetupOpts = {
  window?: { start: string; end: string; durationMin: number };
  bookedTimes: string[];
};

async function setup(opts: SetupOpts) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const window_ = opts.window ?? {
    start: "10:00:00",
    end: "11:00:00",
    durationMin: 30,
  };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const rec: Recorder = { updates: [] };
  const client = makeClient(availability, rec);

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

function dayButtons() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
}
function slotButtons() {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
}
function actionButton() {
  return document.querySelector("[data-approval-action]") as HTMLButtonElement;
}
function showAllSlotsCheckbox() {
  return Array.from(document.querySelectorAll<HTMLInputElement>("input[type='checkbox']")).find(
    (i) => /예약 가능 시간만/.test(i.parentElement?.textContent ?? ""),
  )!;
}

async function pickFutureDay() {
  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  const days = dayButtons();
  const target = days[days.length - 1];
  await act(async () => {
    target.click();
  });
  // 슬롯 영역이 마운트될 때까지 대기 (충돌만 있어 보이는 슬롯이 0개일 수 있음 → 안내 문구로 확인)
  await waitFor(() => {
    const hasSlots = slotButtons().length > 0;
    const hasEmptyMsg = /이 날짜에 예약 가능한 시간이 없습니다/.test(
      document.body.textContent ?? "",
    );
    if (!hasSlots && !hasEmptyMsg) throw new Error("not ready");
  });
}

describe("/booking-change/$bookingId — E2E: 충돌(중복 예약) 시 충돌 UI + 저장 봉쇄", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("모든 가용 슬롯이 booked 일 때: 안내 문구 + 체크 해제 시 disabled/line-through, 액션 버튼 잠김, update 미발생", async () => {
    const { rec } = await setup({ bookedTimes: ["10:00", "10:30"] });
    await pickFutureDay();

    // 1) hideUnavailable=true 기본 → 가시 슬롯 0개 + 안내 문구 노출
    expect(slotButtons().length).toBe(0);
    expect(document.body.textContent).toMatch(/이 날짜에 예약 가능한 시간이 없습니다/);
    // 가용 슬롯이 0이므로 액션 버튼은 잠겨 있어야 한다.
    expect(actionButton().disabled).toBe(true);

    // 2) "예약 가능 시간만 보기" 해제 → 충돌 슬롯이 노출된다.
    await act(async () => {
      showAllSlotsCheckbox().click();
    });
    await waitFor(() => expect(slotButtons().length).toBe(2));

    // 3) 충돌 슬롯 모두 disabled + line-through + 충돌 title
    for (const b of slotButtons()) {
      expect(b.disabled).toBe(true);
      expect(b.className).toMatch(/line-through/);
      expect(b.getAttribute("title")).toBe("이미 예약된 시간입니다");
      expect(b.getAttribute("aria-pressed")).toBe("false");
    }

    // 4) 충돌 슬롯 클릭은 무시 — 어떤 버튼도 선택되지 않는다.
    await act(async () => {
      slotButtons()[0].click();
    });
    expect(slotButtons().every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);

    // 5) 저장/결제 진행 봉쇄 — 액션 버튼 disabled, 강제 클릭해도 update 없음
    expect(actionButton().disabled).toBe(true);
    await act(async () => {
      actionButton().click();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(rec.updates.length).toBe(0);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("일부 슬롯만 충돌일 때: 자동으로 가용 슬롯이 선택되고, 충돌 슬롯은 disabled 로 잠긴 채 클릭이 무시된다", async () => {
    const { rec } = await setup({
      window: { start: "10:00:00", end: "12:00:00", durationMin: 30 },
      bookedTimes: ["11:00"],
    });
    await pickFutureDay();

    // hideUnavailable=true → 충돌 슬롯 11:00 은 숨김, 첫 가용 슬롯(10:00) 자동 선택
    const visibleTimes = slotButtons().map((b) => b.textContent?.match(/\d{2}:\d{2}/)?.[0] ?? "");
    expect(visibleTimes).not.toContain("11:00");
    expect(visibleTimes).toEqual(["10:00", "10:30", "11:30"]);
    const pressed = slotButtons().find((b) => b.getAttribute("aria-pressed") === "true");
    expect(pressed?.textContent).toMatch(/10:00/);
    expect(actionButton().disabled).toBe(false);

    // 체크 해제 → 충돌 슬롯 11:00 도 노출되며 disabled 로 잠긴다.
    await act(async () => {
      showAllSlotsCheckbox().click();
    });
    await waitFor(() => expect(slotButtons().length).toBe(4));
    const conflict = slotButtons().find((b) => /11:00/.test(b.textContent ?? ""))!;
    expect(conflict.disabled).toBe(true);
    expect(conflict.className).toMatch(/line-through/);
    expect(conflict.getAttribute("title")).toBe("이미 예약된 시간입니다");

    // 충돌 슬롯 클릭은 무시 — 기존 선택(10:00) 유지
    await act(async () => {
      conflict.click();
    });
    const stillPressed = slotButtons().find((b) => b.getAttribute("aria-pressed") === "true");
    expect(stillPressed?.textContent).toMatch(/10:00/);

    // 다른 가용 슬롯(10:00) 이 선택됐으므로 액션 버튼은 활성 상태,
    // 단 충돌 시도만 했을 뿐이므로 update 는 여전히 0회.
    expect(actionButton().disabled).toBe(false);
    expect(rec.updates.length).toBe(0);
  });
});
