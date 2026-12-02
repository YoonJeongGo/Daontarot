import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 날짜와 시간 슬롯을 연속으로 바꿀 때 변경 승인 단계 요약의
 * "변경 후" 문구가 항상 마지막 선택값으로 즉시 동기화되는지 검증.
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
    price: 35000,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

type Slot = { time: string; available: boolean; past: boolean; booked: boolean };

function makeClient(
  booking: Record<string, unknown>,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
) {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: chain,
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
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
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

async function setup() {
  vi.resetModules();
  toastSuccess.mockReset();
  toastError.mockReset();

  const window_ = { start: "10:00:00", end: "12:00:00", durationMin: 30 };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const client = makeClient(makeBooking(), availability);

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
      useNavigate: () => vi.fn(),
      useParams: () => ({ bookingId }),
    };
  });

  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => expect(document.querySelector("[data-summary-after]")).not.toBeNull());
}

const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const summaryAfter = () => document.querySelector("[data-summary-after]") as HTMLElement;

async function pickDayWithSlots(skip?: HTMLButtonElement) {
  await waitFor(() => expect(dayButtons().some((day) => !day.disabled)).toBe(true));
  for (const d of dayButtons()) {
    if (d === skip || d.disabled) continue;
    await act(async () => {
      d.click();
    });
    try {
      await waitFor(() => expect(slotButtons().length).toBeGreaterThan(1), {
        timeout: 1000,
      });
      return d;
    } catch {
      /* try next */
    }
  }
  throw new Error("슬롯이 있는 날짜 버튼을 찾지 못했습니다");
}

const dateOf = (label: string) => label.match(/\d+월\s*\d+일/)?.[0] ?? "";
const timeOf = (b: HTMLButtonElement) => b.textContent?.match(/\d{2}:\d{2}/)?.[0] ?? "";
const norm = (s: string) => s.replace(/\s+/g, "");

describe("/booking-change/$bookingId — E2E: 날짜+슬롯 연속 변경 동기화", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("날짜와 시간 슬롯을 연속으로 바꿔도 '변경 후' 가 마지막 선택값으로 동기화된다", async () => {
    await setup();

    // 1) 첫 번째 날짜 + 첫 번째 슬롯 선택
    const dayA = await pickDayWithSlots();
    await act(async () => {
      slotButtons()[0].click();
    });
    const dateA = dateOf(summaryAfter().textContent ?? "");
    const timeA = timeOf(slotButtons()[0]);
    expect(dateA).not.toEqual("");
    await waitFor(() => expect(summaryAfter().textContent).toContain(timeA));

    // 2) 같은 날짜 안에서 다른 슬롯으로 빠르게 전환
    await act(async () => {
      slotButtons()[1].click();
    });
    const timeA2 = timeOf(slotButtons()[1]);
    await waitFor(() => {
      const txt = summaryAfter().textContent ?? "";
      expect(txt).toContain(timeA2);
      expect(txt).not.toContain(timeA);
    });

    // 3) 다른 날짜로 전환 → 새 슬롯 선택
    await pickDayWithSlots(dayA);
    await act(async () => {
      slotButtons()[2].click();
    });
    const dateB = dateOf(summaryAfter().textContent ?? "");
    const timeB = timeOf(slotButtons()[2]);
    expect(norm(dateB)).not.toEqual(norm(dateA));
    await waitFor(() => {
      const txt = norm(summaryAfter().textContent ?? "");
      expect(txt).toContain(norm(dateB));
      expect(txt).toContain(timeB);
    });

    // 4) 같은 날짜에서 한 번 더 슬롯 변경 → 마지막 값만 남는다
    await act(async () => {
      slotButtons()[0].click();
    });
    const timeB2 = timeOf(slotButtons()[0]);
    await waitFor(() => {
      const txt = norm(summaryAfter().textContent ?? "");
      expect(txt).toContain(norm(dateB));
      expect(txt).toContain(timeB2);
      expect(txt).not.toContain(timeB);
      expect(txt).not.toContain(norm(dateA));
    });

    // aria-live 가 유지되어 스크린리더가 변경을 즉시 인지한다
    expect(summaryAfter().getAttribute("aria-live")).toBe("polite");
  });
});
