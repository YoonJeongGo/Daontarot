import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: paid_at=set & status=confirmed 인 예약에서 변경 승인 요청 시
 * bookings.update 가 에러로 응답하면
 *   - bookings.update 는 실패한 1회만 호출되고
 *   - in-flight 가드가 풀려 사용자가 동일 CTA 로 재시도할 수 있어야 하며
 *   - 에러 토스트가 노출되고 /mypage 네비게이션은 일어나지 않아야 한다.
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
const bookingId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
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
  counter: { count: number; payloads: Record<string, unknown>[] },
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
            counter.payloads.push(pendingUpdate);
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
  const counter = { count: 0, payloads: [] as Record<string, unknown>[] };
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

describe("/booking-change/$bookingId — E2E: 변경 승인 요청 실패 시 가드 해제 + update 1회", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("bookings.update 가 에러로 응답하면 가드가 풀려 재시도 가능하고, 실패한 update 는 1회만 호출된다", async () => {
    const { gate, counter } = await setup();

    const cta = actionButton();
    expect(cta.getAttribute("data-approval-action")).toBe("idle");
    expect(cta.textContent).toMatch(/변경 승인 요청 보내기/);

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
    await act(async () => {
      proceed.click();
    });

    // 진행 중에는 외부 액션 버튼이 disabled 로 잠겨 있어야 한다.
    await waitFor(() => expect(actionButton().disabled).toBe(true));
    expect(counter.count).toBe(1);

    // update 가 에러로 응답
    gate.resolve({
      data: null,
      error: { code: "PGRST500", message: "simulated failure" },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // 가드 해제: 외부 액션 버튼이 다시 enabled, 스피너 없음, 상태는 idle 로 복귀
    await waitFor(() => {
      const btn = actionButton();
      expect(btn.disabled).toBe(false);
      expect(btn.querySelector(".animate-spin")).toBeNull();
    });
    expect(actionButton().getAttribute("data-approval-action")).toBe("idle");

    // 에러 토스트 노출, /mypage 네비게이션 없음
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalledWith({ to: "/mypage" });

    // bookings.update 는 실패한 1회만 호출된다
    expect(counter.count).toBe(1);
    expect(counter.payloads[0].reschedule_status).toBe("pending");

    // 재시도 가능: 다시 CTA 를 눌러 흐름을 통과시키면 update 가 1회 더 호출되어야 한다.
    await act(async () => {
      actionButton().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const agree2 = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      agree2!.click();
    });
    const proceed2 = proceedButton()!;
    expect(proceed2.disabled).toBe(false);
    await act(async () => {
      proceed2.click();
    });
    await waitFor(() => expect(counter.count).toBe(2));
  });
});
