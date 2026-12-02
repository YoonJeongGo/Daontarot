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
 * rpc 응답을 외부에서 수동으로 풀 수 있게 만들어, 로딩 상태가 유지/해제되는
 * 순간을 정확히 관찰한다.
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
        return new Promise<{ data: Array<{ booking_time: string }>; error: null }>((resolve) => {
          pending.push({ date, resolve });
        });
      },
    } as unknown as ReturnType<typeof makeSupabaseClient>,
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
      });
    },
    pending,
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

function getSlotGridSpinner(): Element | null {
  // 슬롯 그리드는 grid-cols-4 max-h-44 클래스를 가진다.
  const grid = document.querySelector(".grid-cols-4.max-h-44");
  return grid?.querySelector(".animate-spin") ?? null;
}

describe("/checkout 인라인 편집 — 슬롯 로딩 전환 UI", () => {
  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it("편집 진입 직후에는 슬롯 그리드에 스피너가 보이고 슬롯 버튼은 렌더되지 않는다 → 응답이 오면 스피너가 사라지고 슬롯이 표시된다", async () => {
    const { supabase, flush } = makeManualSupabase({
      "2099-05-01": ["14:00"],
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

    // 응답 전: 슬롯 그리드 내부에 스피너가 떠 있고, 슬롯 버튼은 아직 없다.
    await waitFor(() => {
      expect(getSlotGridSpinner()).not.toBeNull();
    });
    expect(screen.queryByTestId("edit-slot-10:00")).toBeNull();
    expect(screen.queryByTestId("edit-slot-14:00")).toBeNull();

    // 응답 도착
    await flush("2099-05-01");

    // 로딩 해제 + 슬롯 렌더 + 막힌 슬롯 반영
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-10:00")).toBeInTheDocument();
    });
    expect(getSlotGridSpinner()).toBeNull();
    expect(screen.getByTestId("edit-slot-14:00")).toBeDisabled();
  });

  it("날짜 변경 중에는 슬롯 그리드에 스피너가 다시 나타나고 슬롯 버튼이 사라진다 → 응답 후 새 슬롯으로 교체된다", async () => {
    const { supabase, flush } = makeManualSupabase({
      "2099-05-01": ["14:00"],
      "2099-05-02": ["10:00", "10:30"],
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
    await flush("2099-05-01");
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-14:00")).toBeDisabled();
    });
    expect(getSlotGridSpinner()).toBeNull();

    // 날짜 변경 → 로딩 재진입
    await openDatePopover();
    fireEvent.click(screen.getByTestId("pick-day-2"));

    // 새 요청이 풀리기 전: 그리드에 스피너만 보이고 슬롯 버튼은 사라진다.
    await waitFor(() => {
      expect(screen.queryByTestId("edit-slot-14:00")).toBeNull();
    });
    expect(getSlotGridSpinner()).not.toBeNull();
    expect(screen.queryByTestId("edit-slot-10:00")).toBeNull();

    // 응답 도착
    await flush("2099-05-02");

    // 새 날짜의 막힌 슬롯이 반영되고 스피너는 사라진다.
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-10:00")).toBeDisabled();
    });
    expect(screen.getByTestId("edit-slot-10:30")).toBeDisabled();
    // 5/1에서 막혀있던 14:00은 다시 활성
    expect(screen.getByTestId("edit-slot-14:00")).not.toBeDisabled();
    expect(getSlotGridSpinner()).toBeNull();
  });
});
