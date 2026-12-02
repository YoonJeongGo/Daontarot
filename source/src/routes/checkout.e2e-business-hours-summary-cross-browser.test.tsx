import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * 브라우저별 시각 회귀(크로스브라우저 E2E) — 상담 예약을 선택한 뒤
 * /checkout (결제 단계) 에서 노출되는 "운영시간 요약" 이
 *
 *   (1) /consult (예약 선택) 에서 보이는 값과 동일하게 동기화되고,
 *   (2) Chrome / Safari / Firefox 모든 UA 환경에서 동일한 DOM/클래스로
 *       렌더링되는지
 *
 * 검증한다. 두 페이지 모두 동일한 단일 소스(@/lib/merge-business-hours)
 * 위에서 동작하므로, 어떤 UA 에서도 두 마크업은 같은 칩(`business-hours-range-*`)
 * 을 동일한 토큰 클래스로 출력해야 한다.
 *
 * jsdom 은 실제 다중 엔진 렌더러가 아니므로 시각 회귀의 보호 단위는
 *   - "두 페이지가 동일한 칩 testid/텍스트 세트를 노출한다"
 *   - "UA 분기로 마크업이 갈라지지 않는다"
 * 이다.
 */

const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};
const tarotistId = "11111111-1111-1111-1111-111111111111";
const bookingId = "22222222-2222-2222-2222-222222222222";

const FIXED_NOW = new Date("2026-06-03T00:00:00Z");
const SELECTED_DATE = "2026-06-10"; // KST 수요일 (dow=3) — 충분히 미래

// 같은 요일(dow=3) 에 겹치고 중복 등록된 블록들 → 머지 후 두 개의 구간이 남는다:
//   10:00–12:00 + 11:30–13:00 → 10:00–13:00
//   14:00–16:00 + 14:00–16:00 → 14:00–16:00 (중복 제거)
const AVAILABILITY = [
  { day_of_week: 3, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
  { day_of_week: 3, start_time: "11:30", end_time: "13:00", slot_duration_min: 30 },
  { day_of_week: 3, start_time: "14:00", end_time: "16:00", slot_duration_min: 60 },
  { day_of_week: 3, start_time: "14:00", end_time: "16:00", slot_duration_min: 60 },
  // 다른 요일은 노출되지 않아야 한다.
  { day_of_week: 1, start_time: "09:00", end_time: "10:00", slot_duration_min: 30 },
];

const EXPECTED_RANGES = [
  { start: "10:00", end: "13:00" },
  { start: "14:00", end: "16:00" },
];

const tarotistFixture = {
  id: tarotistId,
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

const bookingFixture = {
  id: bookingId,
  booking_date: SELECTED_DATE,
  booking_time: "10:30:00",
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

const UA = {
  chrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  safari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.4; rv:125.0) Gecko/20100101 Firefox/125.0",
} as const;

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", {
    value: ua,
    configurable: true,
  });
}

function normalize(html: string): string {
  return html
    .replace(/\sid="radix-[^"]+"/g, "")
    .replace(/\saria-controls="radix-[^"]+"/g, "")
    .replace(/\saria-labelledby="radix-[^"]+"/g, "");
}

/**
 * /consult 의 운영시간 요약 마크업을 캡쳐한다.
 * 외곽 컨테이너 testid 는 페이지마다 다르므로(consult/checkout 구분),
 * 비교는 "내부 칩" 단위(각 range span 의 testid + 텍스트 + className)로 한다.
 */
async function mountConsultAndCaptureChips() {
  cleanup();
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: { list: [tarotistFixture] },
      tarotist_availability: { list: AVAILABILITY },
    }),
  });
  const mod = await import("./consult");
  render(
    <mod.ConsultPage initialSelectedDate={SELECTED_DATE} initialSelectedTarotistId={tarotistId} />,
  );
  await screen.findByTestId("consult-business-hours-summary", undefined, { timeout: 3000 });
  return collectChips();
}

async function mountCheckoutAndCaptureChips() {
  cleanup();
  installRouteHarness({
    reset: true,
    auth: { user: userFixture },
    supabase: makeSupabaseClient({
      bookings: { single: bookingFixture },
      payment_settings: { single: paymentSettingsFixture },
      tarotist_availability: { list: AVAILABILITY },
    }),
    search: { bookingId },
  });
  const mod = await import("./checkout");
  render(<mod.CheckoutPage />);
  await screen.findByTestId(
    `business-hours-range-${EXPECTED_RANGES[0].start}-${EXPECTED_RANGES[0].end}`,
    undefined,
    { timeout: 3000 },
  );
  return collectChips();
}

/** range 칩들을 testid 기준으로 정규화 수집해 페이지 외곽 차이를 제거한다. */
function collectChips(): Array<{ testid: string; text: string; className: string }> {
  return EXPECTED_RANGES.map((r) => {
    const el = screen.getByTestId(`business-hours-range-${r.start}-${r.end}`);
    return {
      testid: el.getAttribute("data-testid") ?? "",
      text: el.textContent ?? "",
      className: el.getAttribute("class") ?? "",
    };
  });
}

describe("/checkout — 운영시간 요약이 /consult 와 동일하게 동기화 (cross-browser)", () => {
  const originalUA = window.navigator.userAgent;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    setUserAgent(originalUA);
    cleanup();
  });

  it.each(["chrome", "safari", "firefox"] as const)(
    "[%s] /consult 와 /checkout 의 운영시간 칩이 testid·텍스트·클래스 모두 동일하다",
    async (browser) => {
      setUserAgent(UA[browser]);

      const consultChips = await mountConsultAndCaptureChips();
      const checkoutChips = await mountCheckoutAndCaptureChips();

      // 1) 동일한 두 구간이 동일 순서로 노출된다 (머지/중복제거 결과 동기화).
      expect(consultChips).toEqual([
        expect.objectContaining({
          testid: "business-hours-range-10:00-13:00",
          text: "10:00–13:00",
        }),
        expect.objectContaining({
          testid: "business-hours-range-14:00-16:00",
          text: "14:00–16:00",
        }),
      ]);

      // 2) /checkout 마크업이 /consult 와 정확히 같다 (단일 소스 동기화의 증거).
      expect(checkoutChips).toEqual(consultChips);

      // 3) 디자인 토큰(gold) 클래스가 양쪽 모두에 그대로 적용된다.
      for (const c of checkoutChips) {
        expect(c.className).toMatch(/border-gold\/30/);
        expect(c.className).toMatch(/bg-gold\/10/);
        expect(c.className).toMatch(/text-gold/);
      }
    },
  );

  it("Chrome === Safari === Firefox — UA 분기로 /checkout 요약이 갈라지지 않는다", async () => {
    setUserAgent(UA.chrome);
    const chrome = await mountCheckoutAndCaptureChips();

    setUserAgent(UA.safari);
    const safari = await mountCheckoutAndCaptureChips();

    setUserAgent(UA.firefox);
    const firefox = await mountCheckoutAndCaptureChips();

    expect(safari).toEqual(chrome);
    expect(firefox).toEqual(chrome);
  });

  it("운영시간 요약 컨테이너 마크업이 벤더 프리픽스를 노출하지 않는다", async () => {
    // tailwind4-gotchas: 수기 `-webkit-` / `-moz-` 클래스는 Lightning CSS 가
    // 같은 값의 표준 속성을 삭제시키므로 시각 회귀로 이어진다.
    setUserAgent(UA.chrome);
    await mountCheckoutAndCaptureChips();
    const html = normalize(screen.getByTestId("checkout-business-hours-summary").outerHTML);
    expect(html).not.toMatch(/-webkit-/);
    expect(html).not.toMatch(/-moz-/);
    expect(html).not.toMatch(/-ms-/);
  });
});
