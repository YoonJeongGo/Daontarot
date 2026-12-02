import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * E2E — /consult 의 "운영시간 요약 UI" 가 운영자 admin 측에서 등록된
 * `tarotist_availability` 블록을 병합·중복 제거한 결과와 정확히 같은
 * 구간을 보여주는지 검증.
 *
 * 검증 시나리오:
 *   (1) 두 블록이 시간적으로 겹치는 경우      → 하나의 구간으로 합쳐진다.
 *   (2) 두 블록이 같은 끝/시작점에서 맞붙는 경우 → 하나의 구간으로 합쳐진다.
 *   (3) 두 블록이 완전히 동일한 경우(중복 등록) → 한 번만 노출된다.
 *   (4) 떨어져 있는 블록은 그대로 두 구간이 별도로 노출된다.
 *
 * 모두 동일한 타로이스트 + 동일 KST 날짜(수요일, dow=3) 기준으로
 * `tarotist_availability` fixture 만 바꿔가며 재마운트한다.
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

const FIXED_NOW = new Date("2026-06-03T12:00:00Z");
const SELECTED_DATE = "2026-06-03"; // KST 수요일 (dow=3)

type Availability = {
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_duration_min: number;
};

async function mount(availability: Availability[]) {
  cleanup();
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: { list: [tarotistFixture] },
      tarotist_availability: { list: availability },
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

function visibleRanges(): string[] {
  return Array.from(document.querySelectorAll("[data-testid^='business-hours-range-']"))
    .map((el) => el.getAttribute("data-testid")!.replace(/^business-hours-range-/, ""))
    .sort();
}

describe("/consult — business hours summary reflects merged/deduped blocks", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges overlapping ranges into a single summary entry", async () => {
    // 10:00–13:00 과 12:00–15:00 은 12:00–13:00 구간에서 겹친다.
    // 요약은 10:00–15:00 하나로 합쳐져야 한다.
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "13:00", slot_duration_min: 30 },
      { day_of_week: 3, start_time: "12:00", end_time: "15:00", slot_duration_min: 30 },
    ]);
    await waitFor(() => {
      expect(visibleRanges()).toEqual(["10:00-15:00"]);
    });
  });

  it("merges adjacent (touching) ranges into a single summary entry", async () => {
    // 10:00–12:00 + 12:00–14:00 은 12:00 에서 맞붙는다 → 10:00–14:00.
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
      { day_of_week: 3, start_time: "12:00", end_time: "14:00", slot_duration_min: 60 },
    ]);
    await waitFor(() => {
      expect(visibleRanges()).toEqual(["10:00-14:00"]);
    });
  });

  it("deduplicates identical ranges so the same window appears only once", async () => {
    // 동일한 13:00–16:00 가 두 번 등록되어 있어도 요약에는 한 번만 노출되어야 한다.
    await mount([
      { day_of_week: 3, start_time: "13:00", end_time: "16:00", slot_duration_min: 30 },
      { day_of_week: 3, start_time: "13:00", end_time: "16:00", slot_duration_min: 60 },
    ]);
    await waitFor(() => {
      expect(visibleRanges()).toEqual(["13:00-16:00"]);
    });
  });

  it("keeps disjoint ranges as separate summary entries (lunch gap)", async () => {
    // 10:00–12:00 과 14:00–16:00 사이에는 점심 휴게(12:00–14:00) 가 있으므로
    // 병합되지 않고 두 구간이 그대로 노출되어야 한다.
    await mount([
      { day_of_week: 3, start_time: "14:00", end_time: "16:00", slot_duration_min: 60 },
      { day_of_week: 3, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
    ]);
    await waitFor(() => {
      expect(visibleRanges()).toEqual(["10:00-12:00", "14:00-16:00"]);
    });
    // 중간 휴게 구간을 가리키는 testid 는 존재하지 않아야 한다.
    expect(document.querySelector("[data-testid='business-hours-range-12:00-14:00']")).toBeNull();
    expect(screen.queryByTestId("consult-business-hours-empty")).not.toBeInTheDocument();
  });
});
