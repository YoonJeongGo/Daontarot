import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * /checkout — 결제 완료(성공 화면) 후에도 운영시간 요약이 동일하게 유지되는지 E2E 검증.
 *
 *   (1) 입금 보고 전 pending 상태에서 운영시간 요약 칩이 노출된다.
 *   (2) 입금 완료 보고를 중복 클릭했을 때 이미 운영자가 확인한 경우 status=confirmed 를 반환하고
 *       화면이 성공 상태(결제 확정 완료 배너, 단계 인디케이터 3단계 활성)로 전환된다.
 *   (3) 성공 화면에서도 동일한 운영시간 요약 칩이 사라지지 않고 그대로 남아있다.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

vi.mock("@/lib/report-payment.functions", () => ({
  reportPaymentFn: vi.fn(
    async ({
      data,
    }: {
      data: { bookingId: string; depositorName: string; memo?: string | null };
    }) => ({
      ok: true,
      bookingId: data.bookingId,
      status: "confirmed",
      paidAt: "2099-05-01T10:00:00.000Z",
      depositorName: data.depositorName,
      alreadyReported: true,
    }),
  ),
}));
vi.mock("@/lib/profile.functions", () => ({
  saveProfileFn: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@tanstack/react-start", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start");
  return { ...actual, useServerFn: <T,>(fn: T) => fn };
});

const bookingId = "22222222-2222-2222-2222-222222222222";
const tarotistId = "11111111-1111-1111-1111-111111111111";
const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};

const BOOKING_DATE = "2099-05-01";
const DOW = new Date(`${BOOKING_DATE}T00:00:00`).getDay();

// 같은 요일에 겹치는 블록이 등록되어 병합 결과가 하나의 칩(10:00–13:00)이 되도록 구성
const AVAILABILITY = [
  { day_of_week: DOW, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
  { day_of_week: DOW, start_time: "11:30", end_time: "13:00", slot_duration_min: 30 },
];

const EXPECTED_CHIP = { start: "10:00", end: "13:00" };

function makeBooking() {
  return {
    id: bookingId,
    booking_date: BOOKING_DATE,
    booking_time: "11:00:00",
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

function collectChips() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid^="business-hours-range-"]'),
  ).map((el) => ({
    testid: el.getAttribute("data-testid") ?? "",
    text: el.textContent ?? "",
    className: el.getAttribute("class") ?? "",
  }));
}

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
});

describe("E2E: /checkout 결제 완료 후 운영시간 요약 유지", () => {
  it("입금 보고 전후로 운영시간 요약 칩이 동일하게 유지된다", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase: makeSupabaseClient({
        bookings: { single: makeBooking() },
        payment_settings: { single: paymentSettingsFixture },
        profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
        tarotist_availability: { list: AVAILABILITY },
      }),
      search: { bookingId },
    });

    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    // === 단계 1: 초기 로딩 완료 후 운영시간 요약 칩 확인 ===
    await screen.findByText(/예약 정보/);
    await screen.findByTestId(`business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`);

    const initialChips = collectChips();
    expect(initialChips).toHaveLength(1);
    expect(initialChips[0]).toMatchObject({
      testid: `business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`,
      text: `${EXPECTED_CHIP.start}–${EXPECTED_CHIP.end}`,
    });
    expect(initialChips[0].className).toMatch(/border-gold\/30/);
    expect(initialChips[0].className).toMatch(/bg-gold\/10/);
    expect(initialChips[0].className).toMatch(/text-gold/);

    // 결제 진행 단계 인디케이터: 첫 번째 단계가 활성
    const stepper = screen.getByRole("list", { name: /결제 진행 단계/ });
    const steps = stepper.querySelectorAll("li");
    expect(steps[0].getAttribute("aria-current")).toBe("step");

    // === 단계 2: 입금 완료 보고 ===
    fireEvent.change(screen.getByLabelText(/입금자명/), {
      target: { value: "홍길동" },
    });
    fireEvent.click(screen.getByRole("button", { name: /입금 완료 보고/ }));

    // === 단계 3: 성공 화면(결제 확정)으로 전환 확인 ===
    await waitFor(() => {
      expect(screen.getByText("결제 확정 완료")).toBeInTheDocument();
    });

    // 단계 인디케이터: 3단계(예약 확정)가 활성
    const successSteps = stepper.querySelectorAll("li");
    expect(successSteps[2].getAttribute("aria-current")).toBe("step");

    // 성공 토스트
    expect(
      toastSuccess.mock.calls.some(
        (c) => typeof c[0] === "string" && c[0].includes("입금이 확인되어 예약이 확정되었습니다"),
      ),
    ).toBe(true);
    expect(toastError).not.toHaveBeenCalled();

    // === 단계 4: 성공 화면에서도 동일한 운영시간 요약 칩이 유지된다 ===
    const successChips = collectChips();
    expect(successChips).toHaveLength(1);
    expect(successChips[0]).toMatchObject({
      testid: `business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`,
      text: `${EXPECTED_CHIP.start}–${EXPECTED_CHIP.end}`,
    });
    // 디자인 토큰도 동일하게 유지
    expect(successChips[0].className).toMatch(/border-gold\/30/);
    expect(successChips[0].className).toMatch(/bg-gold\/10/);
    expect(successChips[0].className).toMatch(/text-gold/);

    // 칩 set 이 입금 전후로 정확히 동일함
    expect(successChips).toEqual(initialChips);
  });
});
