import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * /checkout — 결제 완료(성공 화면) 진입 이후 **모바일 뷰포트**(iPhone / Android)
 * 에서 페이지 새로고침 / 뒤로가기로 재마운트해도 운영시간 요약 칩
 * (testid, 텍스트, 디자인 토큰)이 동일하게 유지되는지 검증한다.
 *
 * 데스크톱 Chrome/Safari/Firefox 케이스는 별도 cross-browser 테스트에서 다루며,
 * 본 테스트는 모바일 환경 특유의 분기(useIsMobile, matchMedia, 좁은 뷰포트)에서도
 * 동일한 칩 set 이 유지되는지 가드한다.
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

const bookingId = "77777777-7777-7777-7777-777777777777";
const tarotistId = "88888888-8888-8888-8888-888888888888";
const userFixture = {
  id: "99999999-9999-9999-9999-999999999999",
  email: "u@example.com",
};

const BOOKING_DATE = "2099-05-01";
const DOW = new Date(`${BOOKING_DATE}T00:00:00`).getDay();
const AVAILABILITY = [
  { day_of_week: DOW, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
  { day_of_week: DOW, start_time: "11:30", end_time: "13:00", slot_duration_min: 30 },
];
const EXPECTED_CHIP = { start: "10:00", end: "13:00" };

const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  android:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
} as const;

const VIEWPORTS = {
  iphone: { width: 390, height: 844 },
  android: { width: 412, height: 915 },
} as const;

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

function setMobileEnv(ua: string, w: number, h: number) {
  Object.defineProperty(window.navigator, "userAgent", {
    value: ua,
    configurable: true,
  });
  Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: /max-width:\s*7\d\dpx/.test(query),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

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
  await screen.findByText("결제 확정 완료");
  await screen.findByTestId(`business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`);
  return collectChips();
}

const originalUA = window.navigator.userAgent;
const originalW = window.innerWidth;
const originalH = window.innerHeight;

beforeEach(() => {
  cleanup();
});
afterEach(() => {
  Object.defineProperty(window.navigator, "userAgent", {
    value: originalUA,
    configurable: true,
  });
  Object.defineProperty(window, "innerWidth", { value: originalW, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: originalH, configurable: true });
  cleanup();
});

describe("E2E: /checkout 결제 완료 후 모바일 새로고침/뒤로가기에서 운영시간 요약 유지", () => {
  it("iPhone (Safari Mobile) — 재마운트 3회 동안 칩 set 이 동일하다", async () => {
    setMobileEnv(UA.iphone, VIEWPORTS.iphone.width, VIEWPORTS.iphone.height);

    const first = await mountAndCollect();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      testid: `business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`,
      text: `${EXPECTED_CHIP.start}–${EXPECTED_CHIP.end}`,
    });
    expect(first[0].className).toMatch(/border-gold\/30/);
    expect(first[0].className).toMatch(/bg-gold\/10/);
    expect(first[0].className).toMatch(/text-gold/);

    cleanup();
    const afterReload = await mountAndCollect();
    expect(afterReload).toEqual(first);

    cleanup();
    const afterBack = await mountAndCollect();
    expect(afterBack).toEqual(first);
  });

  it("Android (Chrome Mobile) — 재마운트 3회 동안 칩 set 이 동일하다", async () => {
    setMobileEnv(UA.android, VIEWPORTS.android.width, VIEWPORTS.android.height);

    const first = await mountAndCollect();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      testid: `business-hours-range-${EXPECTED_CHIP.start}-${EXPECTED_CHIP.end}`,
      text: `${EXPECTED_CHIP.start}–${EXPECTED_CHIP.end}`,
    });
    expect(first[0].className).toMatch(/border-gold\/30/);

    cleanup();
    const afterReload = await mountAndCollect();
    expect(afterReload).toEqual(first);

    cleanup();
    const afterBack = await mountAndCollect();
    expect(afterBack).toEqual(first);
  });

  it("iPhone === Android 칩 set (모바일 UA/뷰포트 분기 없음)", async () => {
    setMobileEnv(UA.iphone, VIEWPORTS.iphone.width, VIEWPORTS.iphone.height);
    const iphone = await mountAndCollect();

    cleanup();
    setMobileEnv(UA.android, VIEWPORTS.android.width, VIEWPORTS.android.height);
    const android = await mountAndCollect();

    expect(android).toEqual(iphone);
  });
});
