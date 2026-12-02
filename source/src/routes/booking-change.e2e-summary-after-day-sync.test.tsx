import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 변경 승인 단계 요약 카드의 "변경 후" 문구가 날짜(요일) 버튼을 바꿀 때마다
 * 즉시 동기화되는지 검증.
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

describe("/booking-change/$bookingId — E2E: 변경 승인 단계 요약 '변경 후' 날짜 동기화", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("날짜 버튼을 바꿀 때마다 '변경 후' 문구가 즉시 갱신된다", async () => {
    await setup();

    // 슬롯이 로딩되는 미래 날짜 두 개를 찾는다 (과거/마감된 요일 제외).
    async function pickDayWithSlots(skip?: HTMLButtonElement) {
      await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
      const days = dayButtons();
      for (const d of days) {
        if (d === skip || d.disabled) continue;
        await act(async () => {
          d.click();
        });
        try {
          await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0), { timeout: 1000 });
          return d;
        } catch {
          /* try next */
        }
      }
      throw new Error("슬롯이 있는 날짜 버튼을 찾지 못했습니다");
    }

    const dayA = await pickDayWithSlots();

    // 슬롯을 골라야 '변경 후' 가 채워진다
    await act(async () => {
      slotButtons()[0].click();
    });
    const dateOf = (label: string) => label.match(/\d+월\s*\d+일/)?.[0]?.replace(/\s+/g, "") ?? "";
    const dateA = dateOf(
      // 요약 카드의 '변경 후' 텍스트에는 "M월 D일 (요일) · HH:MM" 형식이 들어간다.
      summaryAfter().textContent ?? "",
    );
    expect(dateA).not.toEqual("");

    // 다른 날짜 버튼으로 바꾸면 즉시 새 날짜가 반영된다
    await pickDayWithSlots(dayA);
    await act(async () => {
      slotButtons()[0].click();
    });
    await waitFor(() => {
      const dateB = dateOf(summaryAfter().textContent ?? "");
      expect(dateB).not.toEqual("");
      expect(dateB).not.toEqual(dateA);
    });

    // aria-live 가 설정되어 스크린리더가 변경을 즉시 인지한다
    expect(summaryAfter().getAttribute("aria-live")).toBe("polite");
  });
});
