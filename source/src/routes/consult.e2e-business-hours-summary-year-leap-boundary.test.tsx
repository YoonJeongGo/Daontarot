import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * E2E — /consult 의 운영시간 요약 칩이 **연말(23:59 → 다음 해 00:01) 경계**와
 * **윤년 2월 29일 전후 경계**에서도 선택한 날짜의 요일(dow) 기준으로 정확히
 * 렌더링되는지 검증한다.
 *
 * 요일 레퍼런스:
 *   2024-02-28(수,3), 2024-02-29(목,4), 2024-03-01(금,5)
 *   2024-12-31(화,2), 2025-01-01(수,3)
 *   2099-12-31(목,4), 2100-01-01(금,5), 2100-02-28(일,0)  ← 2100 은 평년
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

async function mountConsult(selectedDate: string) {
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

function expectOnlyChipForDow(dow: number) {
  const chips = collectChips();
  const expected = expectedChipFor(dow);
  expect(chips).toHaveLength(1);
  expect(chips[0]).toMatchObject({
    testid: `business-hours-range-${expected.start}-${expected.end}`,
    text: `${expected.start}–${expected.end}`,
  });
  for (let d = 0; d < 7; d++) {
    if (d === dow) continue;
    const other = expectedChipFor(d);
    expect(
      document.querySelector(`[data-testid="business-hours-range-${other.start}-${other.end}"]`),
    ).toBeNull();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("/consult — 연말/윤년 경계에서 운영시간 요약 칩 요일 정확성", () => {
  // 연말 경계
  it("연말 23:59 UTC — 선택 날짜=2024-12-31(화) 칩만 노출", async () => {
    vi.setSystemTime(new Date("2024-12-31T23:59:00Z"));
    await mountConsult("2024-12-31");
    expectOnlyChipForDow(2);
  });

  it("연초 00:01 UTC — 선택 날짜=2025-01-01(수) 칩만 노출", async () => {
    vi.setSystemTime(new Date("2025-01-01T00:01:00Z"));
    await mountConsult("2025-01-01");
    expectOnlyChipForDow(3);
  });

  it("KST 연말 23:59 (UTC 12-31 14:59) — 선택 날짜=2024-12-31(화) 칩만 노출", async () => {
    vi.setSystemTime(new Date("2024-12-31T14:59:00Z"));
    await mountConsult("2024-12-31");
    expectOnlyChipForDow(2);
  });

  it("KST 새해 00:01 (UTC 12-31 15:01) — 선택 날짜=2025-01-01(수) 칩만 노출, 화요일 블록 비노출", async () => {
    vi.setSystemTime(new Date("2024-12-31T15:01:00Z"));
    await mountConsult("2025-01-01");
    expectOnlyChipForDow(3);
    expect(document.querySelector('[data-testid="business-hours-range-02:00-02:30"]')).toBeNull();
  });

  it("LA(-08:00) 연말 23:59 (UTC 01-01 07:59) — 선택 날짜=2024-12-31(화) 칩만 노출", async () => {
    vi.setSystemTime(new Date("2025-01-01T07:59:00Z"));
    await mountConsult("2024-12-31");
    expectOnlyChipForDow(2);
  });

  // 윤년 경계
  it("윤년 2024-02-28(수) — 수요일 칩만 노출", async () => {
    vi.setSystemTime(new Date("2024-02-28T12:00:00Z"));
    await mountConsult("2024-02-28");
    expectOnlyChipForDow(3);
  });

  it("윤년 2024-02-29(목) 23:59 — 목요일 칩만 노출", async () => {
    vi.setSystemTime(new Date("2024-02-29T23:59:00Z"));
    await mountConsult("2024-02-29");
    expectOnlyChipForDow(4);
  });

  it("윤년 2024-02-29(목) 00:01 — 목요일 칩만 노출", async () => {
    vi.setSystemTime(new Date("2024-02-29T00:01:00Z"));
    await mountConsult("2024-02-29");
    expectOnlyChipForDow(4);
  });

  it("윤년 2024-03-01(금) 00:01 — 금요일 칩만 노출, 목요일 블록 비노출", async () => {
    vi.setSystemTime(new Date("2024-03-01T00:01:00Z"));
    await mountConsult("2024-03-01");
    expectOnlyChipForDow(5);
    expect(document.querySelector('[data-testid="business-hours-range-04:00-04:30"]')).toBeNull();
  });

  it("KST 윤년 2/29 00:01 (UTC 2/28 15:01) — 선택 날짜=2024-02-29(목) 칩만 노출", async () => {
    vi.setSystemTime(new Date("2024-02-28T15:01:00Z"));
    await mountConsult("2024-02-29");
    expectOnlyChipForDow(4);
  });

  // 평년 century 2100
  it("평년 century 2100-02-28(일) — 일요일 칩만 노출", async () => {
    vi.setSystemTime(new Date("2100-02-28T12:00:00Z"));
    await mountConsult("2100-02-28");
    expectOnlyChipForDow(0);
  });

  it("2099-12-31(목) → 2100-01-01(금) 경계 — 각 선택 날짜 요일 칩만 노출", async () => {
    vi.setSystemTime(new Date("2099-12-31T23:59:00Z"));
    await mountConsult("2099-12-31");
    expectOnlyChipForDow(4);

    vi.setSystemTime(new Date("2100-01-01T00:01:00Z"));
    await mountConsult("2100-01-01");
    expectOnlyChipForDow(5);
  });
});
