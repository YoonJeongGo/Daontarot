import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

vi.mock("@/components/ui/calendar", () => ({
  Calendar: ({ onSelect }: { onSelect?: (d: Date | undefined) => void }) => (
    <div data-testid="mock-calendar">
      <button
        type="button"
        data-testid="pick-day-2"
        onClick={() => onSelect?.(new Date("2099-05-02T00:00:00"))}
      >
        2099-05-02
      </button>
      <button
        type="button"
        data-testid="pick-day-3"
        onClick={() => onSelect?.(new Date("2099-05-03T00:00:00"))}
      >
        2099-05-03
      </button>
    </div>
  ),
}));

const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};
const bookingId = "22222222-2222-2222-2222-222222222222";
const tarotistId = "11111111-1111-1111-1111-111111111111";

const booking = {
  id: bookingId,
  booking_date: "2099-05-01",
  booking_time: "13:00:00",
  price: 50000,
  status: "pending_payment",
  depositor_name: null,
  memo: null,
  paid_at: null,
  tarotist_id: tarotistId,
  tarotists: { name: "다온", title: "타로 마스터" },
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

/**
 * 모든 get_occupied_booking_starts 호출을 수동으로 풀 수 있는 fake.
 * 호출 인자(date)를 기록해 중복/순서 검증에 사용한다.
 */
function makeManualSupabase(slotsByDate: Record<string, string[]>) {
  const base = makeSupabaseClient({
    bookings: { single: booking },
    payment_settings: { single: paymentSettingsFixture },
    tarotist_availability: {
      list: Array.from({ length: 7 }, (_, day_of_week) => ({
        day_of_week,
        start_time: "10:00",
        end_time: "22:00",
        slot_duration_min: 30,
      })),
    },
  });
  const rpcCalls: string[] = [];
  const pending: Array<{
    date: string;
    resolve: (v: { data: Array<{ booking_time: string }>; error: null }) => void;
  }> = [];
  return {
    supabase: {
      ...base,
      rpc: (fn: string, params?: Record<string, unknown>) => {
        if (fn !== "get_occupied_booking_starts") return base.rpc(fn, params);
        const date = String(params?._booking_date ?? "");
        rpcCalls.push(date);
        return new Promise<{ data: Array<{ booking_time: string }>; error: null }>((resolve) => {
          pending.push({ date, resolve });
        });
      },
    } as unknown as ReturnType<typeof makeSupabaseClient>,
    rpcCalls,
    pending,
    flush: async (date: string) => {
      const idx = pending.findIndex((p) => p.date === date);
      if (idx < 0) throw new Error(`no pending rpc for ${date}`);
      const { resolve } = pending.splice(idx, 1)[0];
      const slots = slotsByDate[date] ?? [];
      resolve({
        data: slots.map((t) => ({ booking_time: `${t}:00` })),
        error: null,
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    },
  };
}

async function openEdit() {
  fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));
}

async function openDatePopover() {
  const trigger = screen
    .getAllByRole("button")
    .find((b) => /2099-05|날짜 선택/.test(b.textContent ?? ""));
  if (!trigger) throw new Error("date popover trigger not found");
  fireEvent.click(trigger);
  await screen.findByTestId("mock-calendar");
}

describe("/checkout 인라인 편집 — 빠른 연속 날짜 변경", () => {
  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it("서로 다른 두 날짜를 빠르게 전환해도 각 날짜당 RPC는 정확히 한 번만 발생한다", async () => {
    const { supabase, rpcCalls, flush } = makeManualSupabase({
      "2099-05-01": [],
      "2099-05-02": ["10:00"],
      "2099-05-03": ["20:00"],
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await openEdit();
    // 초기 5/1 로딩 완료
    await waitFor(() => expect(rpcCalls).toEqual(["2099-05-01"]));
    await flush("2099-05-01");
    await waitFor(() => expect(screen.getByTestId("edit-slot-10:00")).toBeInTheDocument());

    // 5/2 → 5/3 빠른 연속 선택. 각 날짜는 한 번씩만 호출되어야 한다.
    await openDatePopover();
    fireEvent.click(screen.getByTestId("pick-day-2"));
    fireEvent.click(screen.getByTestId("pick-day-3"));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(rpcCalls).toEqual(["2099-05-01", "2099-05-02", "2099-05-03"]);

    // 인-플라이트 응답을 풀어도 추가 RPC는 발생하지 않는다.
    await flush("2099-05-02");
    await flush("2099-05-03");
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-20:00")).toBeDisabled();
    });
    expect(rpcCalls).toEqual(["2099-05-01", "2099-05-02", "2099-05-03"]);
  });

  it("5/2 → 5/3 빠른 전환에서 늦게 도착한 5/2 응답이 UI를 덮어쓰지 않고 5/3 슬롯만 표시된다", async () => {
    const { supabase, rpcCalls, flush } = makeManualSupabase({
      "2099-05-01": [],
      "2099-05-02": ["10:00", "10:30"], // 이 응답은 stale
      "2099-05-03": ["20:00", "20:30"], // 최신 — 최종 화면에 반영돼야 함
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await openEdit();
    await waitFor(() => expect(rpcCalls).toEqual(["2099-05-01"]));
    await flush("2099-05-01");
    await waitFor(() => expect(screen.getByTestId("edit-slot-10:00")).toBeInTheDocument());

    // 5/2 → 5/3 빠른 연속 변경 (popover 안의 버튼은 즉시 다시 누를 수 있다)
    await openDatePopover();
    fireEvent.click(screen.getByTestId("pick-day-2"));
    fireEvent.click(screen.getByTestId("pick-day-3"));

    // 두 날짜 각각에 대해 단 한 번씩 호출되었어야 한다 (중복 없음).
    expect(rpcCalls).toEqual(["2099-05-01", "2099-05-02", "2099-05-03"]);

    // 의도적으로 stale 응답(5/2)을 먼저 풀어본다.
    await flush("2099-05-02");
    // 가장 최근 선택은 5/3이므로 stale 5/2 응답은 무시되어야 하고,
    // 여전히 로딩 상태이거나 슬롯이 비어 있어야 한다 (10:00이 disabled가 되면 안 됨).
    expect(screen.queryByTestId("edit-slot-10:00")?.matches(":disabled")).not.toBe(true);

    // 최종 5/3 응답 도착
    await flush("2099-05-03");

    // UI는 5/3 기준으로 정착되어야 한다.
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-20:00")).toBeDisabled();
      expect(screen.getByTestId("edit-slot-20:30")).toBeDisabled();
    });
    // 5/2의 막힘 슬롯은 절대 반영되면 안 된다.
    expect(screen.getByTestId("edit-slot-10:00")).not.toBeDisabled();
    expect(screen.getByTestId("edit-slot-10:30")).not.toBeDisabled();
    // 그동안 추가 RPC는 발생하지 않았다.
    expect(rpcCalls).toEqual(["2099-05-01", "2099-05-02", "2099-05-03"]);
  });
});
