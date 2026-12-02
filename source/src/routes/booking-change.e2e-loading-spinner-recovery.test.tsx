import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 결제/저장 진행 중 로딩 스피너/버튼 비활성화 유지, 실패 시 복구.
 *
 *  - 변경 진행 클릭 → bookings.update 가 resolve 되기 전까지:
 *      · "변경 진행" 버튼: disabled, 내부에 animate-spin 스피너 노출
 *      · "닫기" 버튼: disabled
 *  - update 가 에러로 resolve 된 후:
 *      · 스피너 사라지고 버튼이 다시 enabled (submitting=false 로 복구)
 *      · 에러 토스트 노출, /mypage 네비게이션은 발생하지 않음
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

function makeBooking() {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "pending_payment" as const,
    paid_at: null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

type Slot = { time: string; available: boolean; past: boolean; booked: boolean };

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (v: T) => void;
};
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeClient(
  booking: Record<string, unknown>,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
  gate: Deferred<{ data: unknown; error: unknown }>,
) {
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
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (pendingUpdate && table === "bookings") {
            // bookings.update 는 외부에서 제어하는 deferred 로 응답한다.
            return gate.promise.then(resolve);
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
  const gate = deferred<{ data: unknown; error: unknown }>();
  const client = makeClient(makeBooking(), availability, gate);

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
  return { gate };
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
const dialogCloseButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(
    (b) => b.textContent?.trim() === "닫기",
  ) as HTMLButtonElement | undefined;

describe("/booking-change/$bookingId — E2E: 진행 중 스피너/disabled 유지, 실패 시 복구", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("update 진행 중에는 스피너/disabled 가 유지되고, 실패 응답 후 복구된다", async () => {
    const { gate } = await setup();

    // 미래 날짜와 슬롯 선택
    await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
    const days = dayButtons();
    await act(async () => {
      days[days.length - 1].click();
    });
    await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
    await act(async () => {
      slotButtons()[0].click();
    });

    // 변경 모달 열기
    await act(async () => {
      actionButton().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());

    // 동의 후 "변경 진행" 클릭 (응답은 gate 로 보류)
    const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    expect(agree).toBeTruthy();
    await act(async () => {
      agree!.click();
    });
    const proceed = proceedButton();
    expect(proceed).toBeTruthy();
    expect(proceed!.disabled).toBe(false);
    // 클릭 — Promise 가 await 으로 멈추므로 act 가 끝나기를 기다리지 않는다.
    proceed!.click();

    // 진행 중 상태: 스피너 + 두 버튼 모두 disabled
    await waitFor(() => {
      const p = proceedButton();
      expect(p).toBeTruthy();
      expect(p!.disabled).toBe(true);
      expect(p!.querySelector(".animate-spin")).not.toBeNull();
    });
    const closeBtn = dialogCloseButton();
    expect(closeBtn?.disabled).toBe(true);
    // 외부 액션 버튼도 disabled 유지
    expect(actionButton().disabled).toBe(true);

    // 실패 응답으로 풀어준다.
    gate.resolve({
      data: null,
      error: { code: "PGRST500", message: "simulated failure" },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // 복구: 모달이 닫히고(or 진행 버튼이 다시 enabled), 외부 버튼이 다시 enabled,
    //       에러 토스트 노출, /mypage 네비게이션 없음.
    await waitFor(() => {
      expect(actionButton().disabled).toBe(false);
      // 외부 액션 버튼에는 더 이상 스피너가 없어야 한다.
      expect(actionButton().querySelector(".animate-spin")).toBeNull();
    });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalledWith({ to: "/mypage" });
  });
});
