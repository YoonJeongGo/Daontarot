import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * E2E — /consult 의 운영시간 요약 칩이 **자정 직후**(00:01 ~ 00:30) 시각대에서도
 * 선택한 날짜의 요일(dow) 기준으로 정확히 렌더링되는지 검증한다.
 *
 * 회귀 가드 포인트:
 *   - mergeBusinessHoursForDate 는 selectedDate("YYYY-MM-DD") 로부터 dow 를
 *     계산한다. 시스템 시계가 자정을 막 넘긴 새벽이라도, 사용자가 고른 날짜의
 *     로컬 요일을 기준으로 칩이 노출되어야 한다.
 *   - 자매 케이스(자정 직전 23:55)는 `consult.e2e-business-hours-summary-
 *     timezone-midnight.test.tsx` 에서 다룬다. 본 파일은 그 반대편 경계인
 *     00:01 ~ 00:30 구간을 다중 타임존으로 커버한다.
 */

const tarotistFixture = {
  id: "t-1",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

const SELECTED_DATE = "2026-06-03"; // 수요일 (dow=3)
const EXPECTED_DOW = 3;

// 요일별로 시각이 모두 다른 픽스처 — dow=N → 0N:00–0N:30
const AVAILABILITY_PER_DOW = Array.from({ length: 7 }, (_, dow) => ({
  day_of_week: dow,
  start_time: `0${dow}:00`,
  end_time: `0${dow}:30`,
  slot_duration_min: 30,
}));

function expectedChipFor(dow: number) {
  return { start: `0${dow}:00`, end: `0${dow}:30` };
}

function collectChips() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid^="business-hours-range-"]'),
  ).map((el) => ({
    testid: el.getAttribute("data-testid") ?? "",
    text: el.textContent ?? "",
  }));
}

async function mountConsult(selectedDate = SELECTED_DATE) {
  cleanup();
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: { list: [tarotistFixture] },
      tarotist_availability: { list: AVAILABILITY_PER_DOW },
    }),
  });
  const mod = await import("./consult");
  render(
    <mod.ConsultPage
      initialSelectedDate={selectedDate}
      initialSelectedTarotistId={tarotistFixture.id}
    />,
  );
  await screen.findByTestId("consult-business-hours-summary", undefined, {
    timeout: 3000,
  });
}

/**
 * 각 타임존에서 "선택한 날짜의 로컬 자정 직후" 시각을 UTC 로 환산.
 * 사용자가 고른 날짜(SELECTED_DATE="2026-06-03", 수요일) 의 00:01 / 00:15 / 00:30
 * 로컬 시각을 다양한 타임존에서 재현한다.
 */
const TZ_AFTER_MIDNIGHT_CASES: ReadonlyArray<{
  label: string;
  localTime: string;
  utcNow: string;
}> = [
  // UTC 자정 직후
  { label: "UTC 00:01", localTime: "00:01", utcNow: "2026-06-03T00:01:00Z" },
  { label: "UTC 00:15", localTime: "00:15", utcNow: "2026-06-03T00:15:00Z" },
  { label: "UTC 00:30", localTime: "00:30", utcNow: "2026-06-03T00:30:00Z" },
  // KST(+09:00) 00:01 → 전날 UTC 15:01
  {
    label: "Asia/Seoul (+09:00) 00:01",
    localTime: "00:01",
    utcNow: "2026-06-02T15:01:00Z",
  },
  // LA DST(-07:00) 00:30 → UTC 07:30
  {
    label: "America/Los_Angeles (-07:00 DST) 00:30",
    localTime: "00:30",
    utcNow: "2026-06-03T07:30:00Z",
  },
  // Kiritimati(+14:00) 00:15 → 전날 UTC 10:15
  {
    label: "Pacific/Kiritimati (+14:00) 00:15",
    localTime: "00:15",
    utcNow: "2026-06-02T10:15:00Z",
  },
];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("/consult — 운영시간 요약 칩 자정 직후 경계 검증", () => {
  for (const tc of TZ_AFTER_MIDNIGHT_CASES) {
    it(`[${tc.label}] 자정 직후라도 선택 날짜(수요일) 칩만 정확히 노출된다`, async () => {
      vi.setSystemTime(new Date(tc.utcNow));
      await mountConsult();

      const chips = collectChips();
      const expected = expectedChipFor(EXPECTED_DOW);

      expect(chips).toHaveLength(1);
      expect(chips[0]).toMatchObject({
        testid: `business-hours-range-${expected.start}-${expected.end}`,
        text: `${expected.start}–${expected.end}`,
      });

      // 다른 요일 블록(특히 화요일 dow=2 — 자정 직전에 잘못 새어들 수 있는 후보)은
      // 절대 노출되어선 안 된다.
      for (let dow = 0; dow < 7; dow++) {
        if (dow === EXPECTED_DOW) continue;
        const other = expectedChipFor(dow);
        expect(
          document.querySelector(
            `[data-testid="business-hours-range-${other.start}-${other.end}"]`,
          ),
        ).toBeNull();
      }
    });
  }

  it("자정 직후 모든 타임존이 동일한 칩 set 을 노출한다 (TZ-conditional 분기 없음)", async () => {
    const sets: Array<Array<{ testid: string; text: string }>> = [];
    for (const tc of TZ_AFTER_MIDNIGHT_CASES) {
      vi.setSystemTime(new Date(tc.utcNow));
      await mountConsult();
      sets.push(collectChips());
      cleanup();
    }
    const base = sets[0];
    for (let i = 1; i < sets.length; i++) {
      expect(sets[i]).toEqual(base);
    }
  });

  it("자정 직후(KST 00:01) 에 선택 날짜를 다음날(목요일)로 바꾸면 목요일 칩만 노출된다", async () => {
    // wall clock 은 KST 수요일 00:01 (UTC 화 15:01) 인데 사용자가 고른 날짜는 목요일.
    // 칩은 선택 날짜 기준 — 목요일 블록만 보여야 하고, 시계가 가리키는 수요일 블록이
    // 잘못 새어들면 안 된다.
    vi.setSystemTime(new Date("2026-06-02T15:01:00Z"));
    await mountConsult("2026-06-04"); // 목요일 (dow=4)

    const chips = collectChips();
    const expected = expectedChipFor(4);
    expect(chips).toHaveLength(1);
    expect(chips[0].testid).toBe(`business-hours-range-${expected.start}-${expected.end}`);
    // 수요일(03:00–03:30) 블록은 노출되지 않아야 한다.
    expect(document.querySelector('[data-testid="business-hours-range-03:00-03:30"]')).toBeNull();
  });
});
