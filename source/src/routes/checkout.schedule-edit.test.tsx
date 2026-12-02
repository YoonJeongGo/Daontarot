import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

// sonner toasts — capture without rendering <Toaster />
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};

const bookingId = "22222222-2222-2222-2222-222222222222";
const tarotistId = "11111111-1111-1111-1111-111111111111";

function makeBooking(overrides: Record<string, unknown> = {}) {
  // 인라인 편집은 미래의 날짜를 기준으로만 저장이 허용되므로
  // 충분히 미래에 있는 임의 날짜를 기본으로 사용합니다.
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
    ...overrides,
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
 * Build a Supabase fake that:
 *   - serves the booking + payment_settings fixtures via the standard harness,
 *   - returns chosen booked-slot rows from `rpc("get_occupied_booking_starts")`,
 *   - captures `from("bookings").update({...})` calls so we can assert the
 *     payload that the inline schedule editor sends.
 */
function makeSupabaseWithRpc(
  booking: ReturnType<typeof makeBooking>,
  options: {
    bookedSlots?: string[];
    rpcDelayMs?: number;
    updateError?: { message: string } | null;
    updateEmpty?: boolean;
    availabilityEmpty?: boolean;
  } = {},
) {
  const base = makeSupabaseClient({
    bookings: { single: booking },
    payment_settings: { single: paymentSettingsFixture },
    tarotist_availability: {
      list: options.availabilityEmpty
        ? []
        : Array.from({ length: 7 }, (_, day_of_week) => ({
            day_of_week,
            start_time: "10:00",
            end_time: "22:00",
            slot_duration_min: 30,
          })),
    },
  });
  const updateCalls: Array<Record<string, unknown>> = [];
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> | undefined }> = [];

  return {
    supabase: {
      ...base,
      rpc: async (fn: string, params?: Record<string, unknown>) => {
        rpcCalls.push({ fn, params });
        if (fn === "get_occupied_booking_starts") {
          if (options.rpcDelayMs) {
            await new Promise((r) => setTimeout(r, options.rpcDelayMs));
          }
          const slots = options.bookedSlots ?? [];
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
            if (!options.updateError && !options.updateEmpty) Object.assign(booking, values);
            const chained = origUpdate(values);
            if (options.updateError || options.updateEmpty) {
              (chained as Record<string, unknown>).maybeSingle = async () => ({
                data: null,
                error: options.updateError ?? null,
              });
            }
            return chained;
          };
        }
        return builder;
      },
    } as unknown as ReturnType<typeof makeSupabaseClient>,
    updateCalls,
    rpcCalls,
  };
}

describe("/checkout 상담 일정 인라인 편집 통합 테스트", () => {
  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it("UPDATE가 0행이면 성공을 표시하거나 로컬 예약 시간을 바꾸지 않는다", async () => {
    const { supabase } = makeSupabaseWithRpc(makeBooking(), { updateEmpty: true });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));
    fireEvent.click(await screen.findByTestId("edit-slot-15:30"));
    fireEvent.click(screen.getByRole("button", { name: /변경 저장/ }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining("결과를 확인하지 못"),
        expect.any(Object),
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /변경 저장/ })).toBeInTheDocument();
    const summary = screen.getByText(/예약 정보/).closest("section")!;
    expect(within(summary).getByText("13:00")).toBeInTheDocument();
  });

  it("가용시간이 없는 날에는 임의의 고정 시간표를 만들지 않는다", async () => {
    const { supabase } = makeSupabaseWithRpc(makeBooking(), { availabilityEmpty: true });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));
    expect(
      await screen.findByText("이 날짜에는 등록된 예약 가능 시간이 없습니다."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("edit-slot-15:30")).not.toBeInTheDocument();
  });

  it("awaiting_deposit 단계에서만 '상담 일정 변경' 버튼이 노출된다", async () => {
    const booking = makeBooking({ status: "confirmed", paid_at: "2024-01-01T00:00:00Z" });
    const { supabase } = makeSupabaseWithRpc(booking);
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);
    expect(screen.queryByRole("button", { name: /상담 일정 변경/ })).not.toBeInTheDocument();
  });

  it("편집 진입 시 슬롯 로딩이 끝난 뒤 슬롯이 노출되고, 이미 예약된 시간은 비활성화된다", async () => {
    const booking = makeBooking();
    // 본인 시간 13:00은 RPC가 booked로 돌려줘도 UI에서 자동 제외되어야 한다.
    const { supabase } = makeSupabaseWithRpc(booking, {
      bookedSlots: ["13:00", "14:00"],
      rpcDelayMs: 30,
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));

    // 로딩 스피너가 한 번은 노출돼야 한다.
    await waitFor(() => {
      const grid = document.querySelector(".grid.grid-cols-4");
      expect(grid?.querySelector(".animate-spin")).toBeTruthy();
    });

    // 슬롯 로딩이 끝나고 시간 버튼들이 노출된다.
    const slot15 = await screen.findByTestId("edit-slot-15:00");
    expect(slot15).not.toBeDisabled();

    // 다른 사람이 잡은 14:00은 disabled.
    const slot14 = screen.getByTestId("edit-slot-14:00");
    expect(slot14).toBeDisabled();

    // 본인 예약 시간 13:00은 booked에서 제외되어 활성 상태여야 한다.
    const slot13 = screen.getByTestId("edit-slot-13:00");
    expect(slot13).not.toBeDisabled();
  });

  it("비활성 슬롯을 클릭해도 선택되지 않고 저장 버튼은 활성화되지 않는다", async () => {
    const booking = makeBooking();
    const { supabase, updateCalls } = makeSupabaseWithRpc(booking, {
      bookedSlots: ["14:00"],
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));

    const slot14 = await screen.findByTestId("edit-slot-14:00");
    // disabled 속성이 실제로 걸려 있어야 한다.
    expect(slot14).toBeDisabled();
    fireEvent.click(slot14);
    // 선택 강조 클래스가 붙으면 안 된다.
    expect(slot14.className).not.toMatch(/bg-gold\/15/);
    // disabled 버튼 클릭은 어떤 update도 트리거하지 않아야 한다.
    expect(updateCalls).toHaveLength(0);
  });

  it("새 시간을 선택해 저장하면 bookings.update 호출이 올바른 페이로드로 발생하고 UI에 반영된다", async () => {
    const booking = makeBooking();
    const { supabase, updateCalls } = makeSupabaseWithRpc(booking, {
      bookedSlots: ["14:00"],
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));

    // 슬롯이 그려질 때까지 대기 후 15:30 선택
    const slot = await screen.findByTestId("edit-slot-15:30");
    fireEvent.click(slot);

    fireEvent.click(screen.getByRole("button", { name: /변경 저장/ }));

    await waitFor(() => {
      // toast-dedupe 래퍼가 두 번째 인자로 옵션 객체를 넘기므로
      // 호출 인자들을 평탄화해 메시지 포함 여부만 검증한다.
      const messages = toastSuccess.mock.calls
        .map((c) => c[0])
        .filter((m): m is string => typeof m === "string");
      expect(messages.some((m) => m.includes("상담 일정이 변경되었습니다"))).toBe(true);
    });

    expect(toastError).not.toHaveBeenCalled();

    // 정확한 페이로드가 전송됐는지 검증.
    expect(updateCalls).toEqual([{ booking_date: "2099-05-01", booking_time: "15:30:00" }]);

    // 편집 패널이 닫히고, 요약 영역에 새 시간이 노출된다.
    expect(screen.queryByRole("button", { name: /변경 저장/ })).not.toBeInTheDocument();
    const summary = screen.getByText(/예약 정보/).closest("section");
    expect(summary).toBeTruthy();
    expect(within(summary as HTMLElement).getByText(/15:30/)).toBeInTheDocument();
  });
});
