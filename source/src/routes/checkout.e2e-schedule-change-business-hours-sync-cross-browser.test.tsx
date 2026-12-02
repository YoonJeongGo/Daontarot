import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * /checkout — 예약 선택(날짜/시간) 변경 후 운영시간 요약이 즉시 동기화되는지
 * 크로스브라우저 E2E 로 검증한다.
 *
 *   (1) 편집 패널에서 다른 요일의 날짜로 변경 → 저장하면
 *       하단 "운영시간 요약" 칩이 **새 날짜의 요일** 기준으로 즉시 갱신된다
 *       (이전 요일의 칩은 사라지고, 새 요일의 머지 결과가 노출된다).
 *   (2) Chrome / Safari / Firefox UA 환경 모두에서 동일한 칩 set 으로 갱신된다
 *       — UA 분기 없음을 보장한다.
 *
 * jsdom 은 실제 다중 엔진 렌더러가 아니므로 시각 회귀의 보호 단위는
 * "UA 분기로 동기화 결과가 갈라지지 않음" 이다.
 */

// sonner — 실제 토스트 DOM 은 테스트와 무관
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

// jsdom 에서 캘린더는 모킹 — 두 개의 다른 요일 날짜를 선택할 수 있게 한다.
const DATE_INITIAL = "2099-05-06"; // 화요일 (dow=2)
const DATE_NEW = "2099-05-07"; //     수요일 (dow=3)

vi.mock("@/components/ui/calendar", () => ({
  Calendar: ({ onSelect }: { onSelect?: (d: Date | undefined) => void }) => (
    <div data-testid="mock-calendar">
      <button
        type="button"
        data-testid="pick-day-initial"
        onClick={() => onSelect?.(new Date(`${DATE_INITIAL}T00:00:00`))}
      >
        {DATE_INITIAL}
      </button>
      <button
        type="button"
        data-testid="pick-day-new"
        onClick={() => onSelect?.(new Date(`${DATE_NEW}T00:00:00`))}
      >
        {DATE_NEW}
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

// 두 날짜의 요일을 동적으로 계산해 availability 와 정확히 맞춘다 — 하드코딩 실수를 차단.
const DOW_INITIAL = new Date(`${DATE_INITIAL}T00:00:00`).getDay();
const DOW_NEW = new Date(`${DATE_NEW}T00:00:00`).getDay();

// 두 요일에 서로 다른 운영시간을 등록 — 동기화가 실제 일어났는지 칩 텍스트로 검증 가능.
// 같은 요일 내 겹침/중복도 섞어 머지 결과가 단일 칩으로 정리됨을 함께 보장한다.
const AVAILABILITY = [
  // initial 요일: 10:00–12:00 + 11:30–13:00 → 10:00–13:00 (병합)
  { day_of_week: DOW_INITIAL, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
  { day_of_week: DOW_INITIAL, start_time: "11:30", end_time: "13:00", slot_duration_min: 30 },
  // new 요일: 15:00–17:00 + 15:00–17:00 → 15:00–17:00 (중복 제거), 19:00–20:00
  { day_of_week: DOW_NEW, start_time: "15:00", end_time: "17:00", slot_duration_min: 60 },
  { day_of_week: DOW_NEW, start_time: "15:00", end_time: "17:00", slot_duration_min: 60 },
  { day_of_week: DOW_NEW, start_time: "19:00", end_time: "20:00", slot_duration_min: 60 },
];

const EXPECTED_INITIAL = [{ start: "10:00", end: "13:00" }];
const EXPECTED_NEW = [
  { start: "15:00", end: "17:00" },
  { start: "19:00", end: "20:00" },
];

function makeBooking() {
  return {
    id: bookingId,
    booking_date: DATE_INITIAL,
    booking_time: "10:30:00",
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

function makeSupabase() {
  const booking = makeBooking();
  const base = makeSupabaseClient({
    bookings: { single: booking },
    payment_settings: { single: paymentSettingsFixture },
    tarotist_availability: { list: AVAILABILITY },
  });
  return {
    ...base,
    from: (table: string) => {
      const builder = base.from(table);
      if (table === "bookings")
        builder.update = (values: Record<string, unknown>) => {
          Object.assign(booking, values);
          return builder;
        };
      return builder;
    },
    rpc: async (fn: string) => {
      if (fn === "get_occupied_booking_starts") return { data: [], error: null };
      return { data: [], error: null };
    },
  } as unknown as ReturnType<typeof makeSupabaseClient>;
}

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

function collectChips() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid^="business-hours-range-"]'),
  ).map((el) => ({
    testid: el.getAttribute("data-testid") ?? "",
    text: el.textContent ?? "",
    className: el.getAttribute("class") ?? "",
  }));
}

async function mountCheckoutAndChangeSchedule() {
  cleanup();
  installRouteHarness({
    reset: true,
    auth: { user: userFixture },
    supabase: makeSupabase(),
    search: { bookingId },
  });
  const mod = await import("./checkout");
  render(<mod.CheckoutPage />);

  // 초기 요일 기준 칩이 렌더링될 때까지 대기 (운영시간 fetch + merge 완료)
  await screen.findByTestId(
    `business-hours-range-${EXPECTED_INITIAL[0].start}-${EXPECTED_INITIAL[0].end}`,
    undefined,
    { timeout: 3000 },
  );

  // 편집 진입 → 캘린더 팝오버 열기 → 새 요일로 날짜 변경
  fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));
  const triggers = screen.getAllByRole("button");
  const trigger = triggers.find((b) => /2099-05|날짜 선택/.test(b.textContent ?? ""));
  if (!trigger) throw new Error("date popover trigger not found");
  fireEvent.click(trigger);
  await screen.findByTestId("mock-calendar");
  fireEvent.click(screen.getByTestId("pick-day-new"));

  // 새 날짜의 슬롯 중 하나 선택
  const slot = await screen.findByTestId("edit-slot-15:00");
  fireEvent.click(slot);
  await waitFor(() => {
    expect(slot.className).toMatch(/bg-gold\/15/);
  });

  // 저장 → 새 날짜로 booking 갱신
  fireEvent.click(screen.getByRole("button", { name: /변경 저장/ }));

  // 동기화 완료(새 요일 칩 등장)까지 대기 — 갱신이 즉시 일어나야 한다.
  await waitFor(() => {
    expect(
      screen.getByTestId(`business-hours-range-${EXPECTED_NEW[0].start}-${EXPECTED_NEW[0].end}`),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId(`business-hours-range-${EXPECTED_NEW[1].start}-${EXPECTED_NEW[1].end}`),
    ).toBeInTheDocument();
  });
}

describe("/checkout — 일정 변경 후 운영시간 요약이 즉시 동기화 (cross-browser)", () => {
  const originalUA = window.navigator.userAgent;

  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });
  afterEach(() => {
    setUserAgent(originalUA);
    cleanup();
  });

  it.each(["chrome", "safari", "firefox"] as const)(
    "[%s] 날짜 변경 → 저장 시 운영시간 요약 칩이 새 요일 기준으로 즉시 갱신된다",
    async (browser) => {
      setUserAgent(UA[browser]);
      await mountCheckoutAndChangeSchedule();

      const chips = collectChips();

      // 1) 새 요일의 머지 결과가 정확히 동일 순서로 노출된다
      expect(chips.map((c) => ({ testid: c.testid, text: c.text }))).toEqual([
        {
          testid: `business-hours-range-${EXPECTED_NEW[0].start}-${EXPECTED_NEW[0].end}`,
          text: `${EXPECTED_NEW[0].start}–${EXPECTED_NEW[0].end}`,
        },
        {
          testid: `business-hours-range-${EXPECTED_NEW[1].start}-${EXPECTED_NEW[1].end}`,
          text: `${EXPECTED_NEW[1].start}–${EXPECTED_NEW[1].end}`,
        },
      ]);

      // 2) 이전 요일의 칩(10:00–13:00)은 화면에서 사라져야 한다
      expect(
        screen.queryByTestId(
          `business-hours-range-${EXPECTED_INITIAL[0].start}-${EXPECTED_INITIAL[0].end}`,
        ),
      ).not.toBeInTheDocument();

      // 3) 디자인 토큰(gold) 클래스가 갱신된 칩에도 그대로 유지된다
      for (const c of chips) {
        expect(c.className).toMatch(/border-gold\/30/);
        expect(c.className).toMatch(/bg-gold\/10/);
        expect(c.className).toMatch(/text-gold/);
      }

      // 4) 일정 변경 성공 토스트가 떴고, 에러 토스트는 없다
      expect(
        toastSuccess.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes("상담 일정이 변경"),
        ),
      ).toBe(true);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it("Chrome === Safari === Firefox — UA 분기로 동기화 결과가 갈라지지 않는다", async () => {
    setUserAgent(UA.chrome);
    await mountCheckoutAndChangeSchedule();
    const chrome = collectChips();

    setUserAgent(UA.safari);
    await mountCheckoutAndChangeSchedule();
    const safari = collectChips();

    setUserAgent(UA.firefox);
    await mountCheckoutAndChangeSchedule();
    const firefox = collectChips();

    expect(safari).toEqual(chrome);
    expect(firefox).toEqual(chrome);
  });
});
