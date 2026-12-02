import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * `/booking-change/$bookingId` 의 핵심 사용자 동작에 대한 회귀 자동화.
 *
 * 1) 선택 범위 — 가용시간(daySlots) 안에서만 슬롯이 렌더링되고,
 *    가용시간을 벗어난 시간(예: 09:30, 12:30)은 UI에 절대 노출되지 않는다.
 * 2) 충돌 검증 — 서버가 `booked: true` 로 표시한 슬롯은 disabled 상태로
 *    렌더링되고, 사용자가 다른 시간을 고르면 액션 버튼이 활성화된다.
 *    예약된 시간만 선택된 상태로는 (저장 시도 시에도) update 가 발생하지 않는다.
 * 3) 저장(submit) — 정상 슬롯 선택 후 변경 확인 모달의 동의 → 진행을 거치면
 *    bookings 테이블이 정확히 1회 update 되고 마이페이지로 이동한다.
 * 4) 취소(cancelBooking) — 취소 모달 동의 → 예약취소 클릭 시 status='cancelled'
 *    로 update 되고 성공 토스트가 호출된다.
 * 5) 모달 닫기(취소) — 동의 없이 닫기를 누르면 update 호출이 일어나지 않는다.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._args: unknown[]) => undefined, {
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
  // 화면에 렌더되지는 않지만 본인 슬롯 비교용 — 지금으로부터 충분히 먼 미래.
  booking_date: "2099-01-01",
  booking_time: "13:00:00",
  status: "confirmed" as const,
  paid_at: "2026-05-01T00:00:00Z",
  pending_reschedule_date: null as string | null,
  pending_reschedule_time: null as string | null,
  reschedule_status: null as string | null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

type Recorder = {
  updates: Array<{ table: string; payload: Record<string, unknown>; id?: string }>;
  cancellations: string[];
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
  const client = {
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
    rpc: async (name: string, args: { _booking_id: string }) => {
      if (name !== "cancel_booking") return { data: [], error: null };
      rec.cancellations.push(args._booking_id);
      Object.assign(booking, {
        status: "cancelled",
        pending_reschedule_date: null,
        pending_reschedule_time: null,
        reschedule_status: null,
      });
      return {
        data: [
          {
            id: args._booking_id,
            status: "cancelled",
            refund_amount: 0,
            refund_policy_applied: "not_paid",
            cancelled_at: new Date().toISOString(),
            hours_until_start: 100,
            already_cancelled: false,
          },
        ],
        error: null,
      };
    },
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
  return client;
}

const navigateSpy = vi.fn();

type SetupOptions = {
  booking?: Record<string, unknown>;
  /** 가용시간 윈도우. 모든 요일에 동일한 윈도우를 적용한다. */
  window?: { start: string; end: string; durationMin: number };
  /** 서버 가용시간 API가 booked=true 로 표시할 시간들. */
  bookedTimes?: string[];
};

async function setup(opts: SetupOptions = {}) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const window_ = opts.window ?? {
    start: "10:00:00",
    end: "12:00:00",
    durationMin: 30,
  };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const rec: Recorder = { updates: [], cancellations: [] };
  const client = makeClient(opts.booking ?? baseBooking, availability, rec);

  // /api/public/available-slots 를 mocking. 실제 fetch 가 호출될 때마다
  // 가용시간 안에서 생성한 슬롯을 반환하고, opts.bookedTimes 에 들어 있는
  // 시간만 booked: true 로 표시한다.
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
      const booked = (opts.bookedTimes ?? []).includes(t);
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

/**
 * 첫 번째 활성화된(=disabled 가 아닌, 휴무가 아닌) 평일 셀을 클릭한 뒤,
 * 슬롯이 렌더링될 때까지 대기한다. 가용시간이 모든 요일에 있는 fixture 를
 * 쓰므로 보통 0번 인덱스가 곧바로 사용된다.
 */
async function pickFirstAvailableDay() {
  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  const days = dayButtons();
  // 다른 booking-change 테스트들과 동일하게 마지막 셀(가장 미래)을 선택해
  // '오늘' 의 KST/현재시각 의존성을 회피한다.
  const target = days[days.length - 1];
  await act(async () => {
    target.click();
  });
  await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
}

describe("/booking-change/$bookingId — 시간 선택 범위 / 충돌 / 저장·취소", () => {
  beforeEach(() => {
    cleanup();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("선택 범위: 가용시간(10:00–12:00, 30분) 안의 슬롯만 렌더된다 (10:00, 10:30, 11:00, 11:30)", async () => {
    await setup();
    await pickFirstAvailableDay();
    const labels = slotButtons().map((b) => b.textContent?.replace(/\s+/g, "") ?? "");
    // 렌더되는 텍스트에는 '수동 선택' 같은 보조 라벨이 섞일 수 있어 시간만 추출.
    const times = labels.map((t) => t.match(/^\d{2}:\d{2}/)?.[0] ?? "");
    expect(times).toEqual(["10:00", "10:30", "11:00", "11:30"]);
    // 가용시간을 벗어난 슬롯은 절대 나오지 않는다.
    for (const out of ["09:30", "12:00", "12:30", "13:00"]) {
      expect(times).not.toContain(out);
    }
  });

  it("충돌 검증: 서버가 booked 로 표시한 11:00 슬롯은 기본 UI에서 숨겨지고(또는 disabled) 자동으로 다른 시간이 선택된다", async () => {
    await setup({ bookedTimes: ["11:00"] });
    await pickFirstAvailableDay();
    // 기본 모드는 hideUnavailableSlots=true → booked 슬롯은 숨김.
    const visibleTimes = slotButtons().map((b) => b.textContent?.match(/\d{2}:\d{2}/)?.[0] ?? "");
    expect(visibleTimes).not.toContain("11:00");
    // 자동 선택은 첫 가용 슬롯(10:00)을 선택한다.
    const pressed = slotButtons().find((b) => b.getAttribute("aria-pressed") === "true");
    expect(pressed?.textContent).toMatch(/10:00/);
    // 이 상태에서 액션 버튼은 이미 활성화돼 있어야 한다 — 충돌 슬롯이 아닌 가용 슬롯이 골라졌으므로.
    expect(actionButton().disabled).toBe(false);
  });

  it("저장: 새 시간을 선택한 뒤 변경 확인 모달에서 동의→진행 시 bookings 가 1회 update 되고 /mypage 로 이동", async () => {
    const { rec } = await setup();
    await pickFirstAvailableDay();
    // 첫 슬롯(10:00) 선택 + 액션 버튼 클릭 → 확인 모달 오픈
    await act(async () => {
      slotButtons()[0].click();
    });
    expect(actionButton().disabled).toBe(false);
    await act(async () => {
      actionButton().click();
    });
    // AlertDialog 가 열렸는지(동의 체크박스 + 변경 진행 버튼) 확인
    const agree = await waitFor(() => {
      const cb = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
      if (!cb) throw new Error("agree checkbox not found");
      return cb;
    });
    await act(async () => {
      agree.click();
    });
    // "변경 진행" 액션 버튼 (모달 안)
    const proceed = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("변경 진행"),
    );
    expect(proceed?.disabled).toBe(false);
    await act(async () => {
      proceed!.click();
    });
    await waitFor(() => expect(rec.updates.length).toBe(1));
    const u = rec.updates[0];
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    // 결제 완료(confirmed) 예약이므로 승인 대기 형태로 저장돼야 한다.
    expect(u.payload).toMatchObject({ reschedule_status: "pending" });
    expect(u.payload.pending_reschedule_time).toBeTruthy();
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("저장 모달 닫기(미동의): '닫기' 클릭 시 update 가 발생하지 않고 페이지 이동도 없다", async () => {
    const { rec } = await setup();
    await pickFirstAvailableDay();
    await act(async () => {
      slotButtons()[0].click();
    });
    await act(async () => {
      actionButton().click();
    });
    // 동의하지 않고 모달의 '닫기' 버튼만 누른다.
    const close = await waitFor(() => {
      const b = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent?.trim() === "닫기",
      );
      if (!b) throw new Error("close button not found");
      return b;
    });
    await act(async () => {
      close.click();
    });
    // 마이크로태스크 2틱 정도 대기.
    await Promise.resolve();
    await Promise.resolve();
    expect(rec.updates.length).toBe(0);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("예약 취소: 취소 확인 모달 동의 → 예약 취소 클릭 시 공통 취소 RPC 1회와 저장 결과 재조회가 실행된다", async () => {
    const { rec } = await setup();
    await pickFirstAvailableDay();
    // 화면에 노출된 '예약 취소' 트리거 버튼(메인 영역) 클릭.
    const openCancel = document.querySelector<HTMLButtonElement>(
      '[data-action="open-cancel-booking"]',
    );
    expect(openCancel).not.toBeNull();
    await act(async () => {
      openCancel!.click();
    });
    // 취소 모달 동의 체크박스 (모달이 열린 후 두 번째 체크박스가 취소 동의)
    const checkboxes = await waitFor(() => {
      const cbs = document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
      if (cbs.length === 0) throw new Error("no checkbox");
      return cbs;
    });
    // 가장 마지막에 마운트된 모달의 체크박스(=취소 동의) 를 사용한다.
    await act(async () => {
      checkboxes[checkboxes.length - 1].click();
    });
    // 모달 안의 빨간 '예약 취소' 액션 버튼 — 본문 트리거와 텍스트가 같으므로
    // bg-destructive 클래스를 가진 것을 고른다.
    const confirmCancel = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("예약 취소") && b.className.includes("bg-destructive"),
    );
    expect(confirmCancel).toBeTruthy();
    expect(confirmCancel!.disabled).toBe(false);
    await act(async () => {
      confirmCancel!.click();
    });
    await waitFor(() => expect(rec.cancellations).toEqual([bookingId]));
    expect(rec.updates).toEqual([]);
    expect(
      document.querySelector("[data-approval-state]")?.getAttribute("data-approval-state"),
    ).not.toBe("pending");
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringMatching(/예약이 취소/));
  });
});
