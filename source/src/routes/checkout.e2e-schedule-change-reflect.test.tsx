import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

// ---- sonner toasts ----
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

// 캘린더는 jsdom에서 다루기 번거롭기 때문에 단순 버튼 목록으로 대체한다.
vi.mock("@/components/ui/calendar", () => ({
  Calendar: ({ onSelect }: { onSelect?: (d: Date | undefined) => void }) => (
    <div data-testid="mock-calendar">
      <button
        type="button"
        data-testid="pick-day-1"
        onClick={() => onSelect?.(new Date("2099-05-01T00:00:00"))}
      >
        2099-05-01
      </button>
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

function makeBooking() {
  return {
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
}

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

/**
 * 날짜별 booked 슬롯을 응답하고 bookings.update 페이로드를 캡쳐하는 Supabase fake.
 */
function makeSupabaseFake(
  booking: ReturnType<typeof makeBooking>,
  slotsByDate: Record<string, string[]>,
) {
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
  const updateCalls: Array<Record<string, unknown>> = [];

  return {
    supabase: {
      ...base,
      rpc: async (fn: string, params?: Record<string, unknown>) => {
        if (fn === "get_occupied_booking_starts") {
          const date = String(params?._booking_date ?? "");
          const slots = slotsByDate[date] ?? [];
          return {
            data: slots.map((t) => ({ booking_time: `${t}:00` })),
            error: null,
          };
        }
        return { data: [], error: null };
      },
      from: (table: string) => {
        const builder = base.from(table) as Record<string, unknown>;
        if (table === "bookings") {
          const origUpdate = builder.update as (...a: unknown[]) => unknown;
          builder.update = (values: Record<string, unknown>) => {
            updateCalls.push(values);
            Object.assign(booking, values);
            return origUpdate(values);
          };
        }
        return builder;
      },
    } as unknown as ReturnType<typeof makeSupabaseClient>,
    updateCalls,
  };
}

async function enterEditMode() {
  fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));
  await screen.findByTestId("edit-slot-10:00");
}

async function openDatePopover() {
  const triggers = screen.getAllByRole("button");
  const trigger = triggers.find((b) => /2099-05|날짜 선택/.test(b.textContent ?? ""));
  if (!trigger) throw new Error("date popover trigger not found");
  fireEvent.click(trigger);
  await screen.findByTestId("mock-calendar");
}

describe("/checkout E2E — 상담 일정 변경 시 선택 슬롯과 예약 시간 갱신", () => {
  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it("날짜와 시간을 모두 바꿔 저장하면 update 페이로드와 요약 UI가 새 값으로 갱신된다", async () => {
    const booking = makeBooking();
    const { supabase, updateCalls } = makeSupabaseFake(booking, {
      "2099-05-01": ["14:00"],
      "2099-05-02": ["11:00"], // 5/2의 11:00만 booked
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await enterEditMode();

    // 1) 날짜를 5/2로 변경 → 새 슬롯 로딩 대기
    await openDatePopover();
    fireEvent.click(screen.getByTestId("pick-day-2"));
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-11:00")).toBeDisabled();
    });
    // 5/1에서 막혀있던 14:00은 5/2에서는 다시 활성
    expect(screen.getByTestId("edit-slot-14:00")).not.toBeDisabled();

    // 2) 새 시간(16:00)을 선택 → 선택 강조 클래스가 붙어야 한다
    const slot16 = screen.getByTestId("edit-slot-16:00");
    fireEvent.click(slot16);
    await waitFor(() => {
      expect(slot16.className).toMatch(/bg-gold\/15/);
    });
    // 이전 booking_time(13:00)은 더 이상 선택 상태가 아니다
    const slot13 = screen.getByTestId("edit-slot-13:00");
    expect(slot13.className).not.toMatch(/bg-gold\/15/);

    // 3) 저장
    fireEvent.click(screen.getByRole("button", { name: /변경 저장/ }));

    await waitFor(() => {
      const messages = toastSuccess.mock.calls
        .map((c) => c[0])
        .filter((m): m is string => typeof m === "string");
      expect(messages.some((m) => m.includes("상담 일정이 변경되었습니다"))).toBe(true);
    });
    expect(toastError).not.toHaveBeenCalled();

    // update 페이로드는 새 날짜+시간이어야 한다
    expect(updateCalls).toEqual([{ booking_date: "2099-05-02", booking_time: "16:00:00" }]);

    // 편집 패널이 닫힌다
    expect(screen.queryByRole("button", { name: /변경 저장/ })).not.toBeInTheDocument();

    // 요약 영역에 새 날짜/시간이 노출된다 (이전 13:00은 사라져야 한다)
    const summary = screen.getByText(/예약 정보/).closest("section") as HTMLElement;
    expect(summary).toBeTruthy();
    expect(within(summary).getByText(/16:00/)).toBeInTheDocument();
    expect(within(summary).queryByText(/13:00/)).not.toBeInTheDocument();
  });

  it("날짜는 그대로 두고 시간만 바꿔 저장하면 시간만 갱신된다", async () => {
    const booking = makeBooking();
    const { supabase, updateCalls } = makeSupabaseFake(booking, {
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

    await enterEditMode();

    // 17:30 선택
    const newSlot = screen.getByTestId("edit-slot-17:30");
    fireEvent.click(newSlot);
    await waitFor(() => {
      expect(newSlot.className).toMatch(/bg-gold\/15/);
    });

    fireEvent.click(screen.getByRole("button", { name: /변경 저장/ }));

    await waitFor(() => {
      expect(updateCalls).toEqual([{ booking_date: "2099-05-01", booking_time: "17:30:00" }]);
    });

    const summary = screen.getByText(/예약 정보/).closest("section") as HTMLElement;
    expect(within(summary).getByText(/17:30/)).toBeInTheDocument();
    expect(within(summary).queryByText(/13:00/)).not.toBeInTheDocument();
  });
});
