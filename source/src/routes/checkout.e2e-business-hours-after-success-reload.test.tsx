import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * /checkout — 결제 완료(성공 화면) 진입 이후 페이지 새로고침/뒤로가기로
 * 컴포넌트가 다시 마운트되어도 운영시간 요약 칩(testid, 텍스트, 디자인 토큰)이
 * 동일하게 유지되는지 검증한다.
 *
 * 새로고침/뒤로가기는 라우터 관점에서 컴포넌트가 새로 마운트되고 서버에서
 * booking 행을 다시 읽어오는 상황과 동일하다. 이 시나리오에서는 이미 결제가
 * 확정된 booking 행(`status: "confirmed"`, `paid_at != null`)을 픽스처로 두고
 * 다음을 확인한다:
 *   (1) 첫 마운트 시 성공 화면이 노출되고 운영시간 요약 칩이 렌더링된다.
 *   (2) 컴포넌트를 cleanup 후 다시 mount(새로고침)해도 칩이 동일하게 유지된다.
 *   (3) 한 번 더 mount(뒤로가기 후 재진입)해도 동일하다.
 */

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));
vi.mock("@/lib/report-payment.functions", () => ({
  reportPaymentFn: vi.fn(),
}));
vi.mock("@/lib/profile.functions", () => ({
  saveProfileFn: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@tanstack/react-start", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start");
  return { ...actual, useServerFn: <T,>(fn: T) => fn };
});

const bookingId = "44444444-4444-4444-4444-444444444444";
const tarotistId = "55555555-5555-5555-5555-555555555555";
const userFixture = {
  id: "66666666-6666-6666-6666-666666666666",
  email: "u@example.com",
};

const BOOKING_DATE = "2099-05-01";
const DOW = new Date(`${BOOKING_DATE}T00:00:00`).getDay();

// 겹치는 두 블록이 하나의 칩(10:00–13:00)으로 병합되도록 구성
const AVAILABILITY = [
  { day_of_week: DOW, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
  { day_of_week: DOW, start_time: "11:30", end_time: "13:00", slot_duration_min: 30 },
];

const EXPECTED_CHIP = { start: "10:00", end: "13:00" };

function makeConfirmedBooking() {
  return {
    id: bookingId,
    booking_date: BOOKING_DATE,
    booking_time: "11:00:00",
    price: 50000,
    status: "confirmed",
    depositor_name: "홍길동",
    memo: null,
    paid_at: "2099-05-01T10:00:00.000Z",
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

async function mountAndCollect() {
  installRouteHarness({
    reset: true,
    auth: { user: userFixture },
    supabase: makeSupabaseClient({
      bookings: { single: makeConfirmedBooking() },
      payment_settings: { single: paymentSettingsFixture },
      profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
      tarotist_availability: { list: AVAILABILITY },
    }),
    search: { bookingId },
  });
  const checkout = await import("./checkout");
  render(<checkout.CheckoutPage />);
  // 성공 화면 진입 + 칩 렌더링 대기
  await screen.findByText("결제 확정 완료");
  await screen.findByTestId(`business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`);
  return collectChips();
}

beforeEach(() => {
  cleanup();
});

describe("E2E: /checkout 결제 완료 후 새로고침/뒤로가기에서 운영시간 요약 유지", () => {
  it("새로고침/뒤로가기로 재마운트해도 칩 set 이 동일하게 유지된다", async () => {
    // 1차 마운트 — 최초 진입
    const firstChips = await mountAndCollect();
    expect(firstChips).toHaveLength(1);
    expect(firstChips[0]).toMatchObject({
      testid: `business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`,
      text: `${EXPECTED_CHIP.start}–${EXPECTED_CHIP.end}`,
    });
    expect(firstChips[0].className).toMatch(/border-gold\/30/);
    expect(firstChips[0].className).toMatch(/bg-gold\/10/);
    expect(firstChips[0].className).toMatch(/text-gold/);

    // 2차 마운트 — 페이지 새로고침 시뮬레이션
    cleanup();
    const afterReloadChips = await mountAndCollect();
    expect(afterReloadChips).toEqual(firstChips);

    // 3차 마운트 — 뒤로가기 후 재진입 시뮬레이션
    cleanup();
    const afterBackChips = await mountAndCollect();
    expect(afterBackChips).toEqual(firstChips);
  });
});
