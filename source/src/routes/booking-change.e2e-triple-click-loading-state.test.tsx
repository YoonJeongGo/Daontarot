import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: "변경 진행" 버튼 연타 시 bookings.update 가 1회만 호출되는지 검증.
 *
 *  - update 응답을 deferred 로 보류한 채 같은 틱에서 click() 을 여러 번 호출.
 *  - 가드(submittingRef + disabled) 덕분에 update 는 정확히 1회만 호출되어야 한다.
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

function deferred<T>() {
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
  gate: { promise: Promise<{ data: unknown; error: unknown }> },
  counter: { count: number },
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
            counter.count += 1;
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
  const counter = { count: 0 };
  const client = makeClient(makeBooking(), availability, gate, counter);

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
  return { gate, counter };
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

describe("/booking-change/$bookingId — E2E: 3회 연타 중 로딩/disabled 유지", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("3회 연타 동안 스피너/disabled 유지, 완료 후에만 다시 활성화/네비게이션된다", async () => {
    const { gate, counter } = await setup();

    // Wait for asynchronous availability before clicking the enabled day.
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
    // 같은 틱에서 3회 연타.
    await act(async () => {
      proceed.click();
      proceed.click();
      proceed.click();
    });

    // 진행 중: proceed 버튼 disabled + 스피너, 외부 액션 버튼 disabled, /mypage 네비게이션 없음.
    await waitFor(() => {
      const p = proceedButton();
      expect(p).toBeTruthy();
      expect(p!.disabled).toBe(true);
      expect(p!.querySelector(".animate-spin")).not.toBeNull();
    });
    expect(actionButton().disabled).toBe(true);
    expect(navigateSpy).not.toHaveBeenCalled();

    // 추가로 시간이 지나도(마이크로태스크 처리) 여전히 disabled — gate 가 풀리기 전에는 복구되지 않는다.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(actionButton().disabled).toBe(true);
    expect(navigateSpy).not.toHaveBeenCalled();

    // 응답을 풀어 완료.
    gate.resolve({ data: null, error: null });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // 완료 후: bookings.update 는 1회, /mypage 네비게이션 1회.
    expect(counter.count).toBe(1);
    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });
});
