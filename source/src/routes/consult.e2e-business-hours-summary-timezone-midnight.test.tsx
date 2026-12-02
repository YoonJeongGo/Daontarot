import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * E2E — /consult 의 운영시간 요약 칩이 **다양한 타임존**과
 * **자정/요일 경계 직전 시각**(밤 23:55)에서도 올바른 요일(dow)을
 * 기준으로 렌더링되는지 검증한다.
 *
 * 회귀 가드 포인트:
 *   - mergeBusinessHoursForDate 는 selectedDate("YYYY-MM-DD")로부터 dow 를
 *     계산한다. 시스템 시계가 자정 직전이거나 다른 타임존이라도, 사용자가
 *     고른 날짜 자체의 요일을 기준으로 칩이 노출되어야 한다.
 *   - 즉 SELECTED_DATE="2026-06-03"(수요일, dow=3)을 고른 사용자에게는
 *     TZ=UTC / Asia/Seoul / America/Los_Angeles / Pacific/Kiritimati
 *     어디서든 "수요일 블록(09:00–09:30)" 칩만 보이고,
 *     다른 요일 블록은 나타나면 안 된다.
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

async function mountConsult() {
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
      initialSelectedDate={SELECTED_DATE}
      initialSelectedTarotistId={tarotistFixture.id}
    />,
  );
  await screen.findByTestId("consult-business-hours-summary", undefined, {
    timeout: 3000,
  });
}

/**
 * 각 타임존에서 "선택한 날짜의 로컬 자정 직전(23:55)" 시각을 UTC 로 환산.
 * 이 ISO 문자열을 vi.setSystemTime 에 넣으면 wall clock 이 해당 로컬 시각이 된다.
 */
const TZ_CASES: ReadonlyArray<{
  label: string;
  utcNowAtLocal2355: string;
}> = [
  // UTC 23:55
  { label: "UTC", utcNowAtLocal2355: "2026-06-03T23:55:00Z" },
  // Asia/Seoul (+09:00) 23:55 → UTC 14:55
  { label: "Asia/Seoul (+09:00)", utcNowAtLocal2355: "2026-06-03T14:55:00Z" },
  // America/Los_Angeles (DST -07:00 in June) 23:55 → UTC 06:55 다음날
  {
    label: "America/Los_Angeles (-07:00 DST)",
    utcNowAtLocal2355: "2026-06-04T06:55:00Z",
  },
  // Pacific/Kiritimati (+14:00) 23:55 → UTC 09:55
  {
    label: "Pacific/Kiritimati (+14:00)",
    utcNowAtLocal2355: "2026-06-03T09:55:00Z",
  },
];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("/consult — 운영시간 요약 칩 타임존/자정 경계 검증", () => {
  for (const tz of TZ_CASES) {
    it(`[${tz.label}] 23:55 자정 직전이어도 선택 날짜(수요일) 칩만 노출된다`, async () => {
      vi.setSystemTime(new Date(tz.utcNowAtLocal2355));
      await mountConsult();

      const chips = collectChips();
      const expected = expectedChipFor(EXPECTED_DOW);

      // 정확히 수요일 칩 하나만 노출
      expect(chips).toHaveLength(1);
      expect(chips[0]).toMatchObject({
        testid: `business-hours-range-${expected.start}-${expected.end}`,
        text: `${expected.start}–${expected.end}`,
      });

      // 다른 요일 블록은 절대 새지 않는다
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

  it("모든 타임존이 동일한 칩 set 을 노출한다 (TZ-conditional 분기 없음)", async () => {
    const sets: Array<Array<{ testid: string; text: string }>> = [];
    for (const tz of TZ_CASES) {
      vi.setSystemTime(new Date(tz.utcNowAtLocal2355));
      await mountConsult();
      sets.push(collectChips());
      cleanup();
    }
    const base = sets[0];
    for (let i = 1; i < sets.length; i++) {
      expect(sets[i]).toEqual(base);
    }
  });

  it("선택 날짜를 목요일로 바꾸면 목요일 칩만 노출된다 (요일 경계 교차)", async () => {
    // 수요일 23:55(KST) 직전 — wall clock 은 수요일이지만 사용자가 고른
    // selectedDate 는 목요일("2026-06-04"). 칩은 목요일 블록만 보여야 한다.
    vi.setSystemTime(new Date("2026-06-03T14:55:00Z")); // KST 수 23:55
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
        initialSelectedDate="2026-06-04" // 목요일 (dow=4)
        initialSelectedTarotistId={tarotistFixture.id}
      />,
    );
    await screen.findByTestId("consult-business-hours-summary", undefined, {
      timeout: 3000,
    });

    const chips = collectChips();
    const expected = expectedChipFor(4);
    expect(chips).toHaveLength(1);
    expect(chips[0].testid).toBe(`business-hours-range-${expected.start}-${expected.end}`);
    // 수요일 블록은 보이지 않아야 한다
    expect(document.querySelector('[data-testid="business-hours-range-03:00-03:30"]')).toBeNull();
  });
});
