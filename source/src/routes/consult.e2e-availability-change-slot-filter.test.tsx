import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * E2E — 상담 가능 시간대(영업시간 / 최소 슬롯 간격)가 변경되었을 때
 * /consult 의 슬롯 옵션이 올바르게 필터링되어 노출되는지 검증.
 *
 * 운영자가 admin 페이지에서 `tarotist_availability` 의 start_time /
 * end_time / slot_duration_min 을 바꾸면, 사용자 측 슬롯 그리드는
 * 즉시(다음 진입 시) 그 설정을 반영해야 한다. 이 파일은 동일한
 * tarotist 와 동일한 날짜(고정 KST)를 기준으로 가용시간 설정만 바꿔
 * 가며 렌더했을 때, 노출되는 `slot-HH:MM` testid 의 집합이 설정에 정확히
 * 대응하는지 확인한다.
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

// 2026-06-03 = Wed(DOW 3) — 모든 케이스의 가용시간 fixture 도 day_of_week:3 로 등록.
const FIXED_NOW = new Date("2026-06-03T09:00:00+09:00");
const SELECTED_DATE = "2026-06-03";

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
  await screen.findByTestId("consult-date-grid", undefined, { timeout: 3000 });
}

function visibleSlotTimes(): string[] {
  return Array.from(document.querySelectorAll("[data-testid^='slot-']"))
    .map((el) => el.getAttribute("data-testid")!.replace(/^slot-/, ""))
    .sort();
}

describe("/consult — availability change reflects in slot options", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("excludes elapsed slots on today's date while retaining later slots", async () => {
    // The route compares local calendar dates and local wall-clock times.
    vi.setSystemTime(new Date(2026, 5, 3, 13, 0));
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "15:00", slot_duration_min: 30 },
    ]);
    await screen.findByTestId("slot-13:30");
    expect(visibleSlotTimes()).toEqual(["13:30", "14:00", "14:30"]);
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    expect(screen.queryByTestId("slot-13:00")).not.toBeInTheDocument();
  });

  it("narrows business hours (10:00–18:00 → 13:00–16:00) drops out-of-range slots", async () => {
    // 1) 기본 영업시간 10:00–18:00 / 30분 간격
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
    });
    const wide = visibleSlotTimes();
    expect(wide).toContain("10:00");
    expect(wide).toContain("12:30");
    expect(wide).toContain("17:30");
    expect(wide).not.toContain("18:00"); // generator 는 end 미포함

    // 2) 운영자가 영업시간을 13:00–16:00 으로 축소했다고 가정 — 재마운트
    await mount([
      { day_of_week: 3, start_time: "13:00", end_time: "16:00", slot_duration_min: 30 },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("slot-13:00")).toBeInTheDocument();
    });
    const narrow = visibleSlotTimes();
    expect(narrow).toEqual(["13:00", "13:30", "14:00", "14:30", "15:00", "15:30"]);
    // 축소 전 노출되던 외곽 슬롯이 모두 사라졌는지 확인
    expect(narrow).not.toContain("10:00");
    expect(narrow).not.toContain("12:30");
    expect(narrow).not.toContain("16:00"); // end 경계 미포함
    expect(narrow).not.toContain("17:30");
  });

  it("changing slot interval (30min → 60min) halves the available slot count", async () => {
    // 1) 10:00–13:00 / 30분 → 10:00, 10:30, 11:00, 11:30, 12:00, 12:30
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "13:00", slot_duration_min: 30 },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
    });
    expect(visibleSlotTimes()).toEqual(["10:00", "10:30", "11:00", "11:30", "12:00", "12:30"]);

    // 2) 운영자가 슬롯 간격을 60분으로 늘렸다고 가정 — 10:00, 11:00, 12:00 만 남아야 한다.
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "13:00", slot_duration_min: 60 },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
    });
    const after = visibleSlotTimes();
    expect(after).toEqual(["10:00", "11:00", "12:00"]);
    // 30분 단위 슬롯은 모두 사라졌는지 확인
    expect(after).not.toContain("10:30");
    expect(after).not.toContain("11:30");
    expect(after).not.toContain("12:30");
  });

  it("merges multiple availability ranges and de-duplicates overlapping slot times", async () => {
    // 같은 요일에 두 개의 운영시간 블록이 등록된 경우(예: 점심 휴게).
    // 10:00–12:00 / 30분 + 14:00–16:00 / 60분
    await mount([
      { day_of_week: 3, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
      { day_of_week: 3, start_time: "14:00", end_time: "16:00", slot_duration_min: 60 },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
    });
    const slots = visibleSlotTimes();
    expect(slots).toEqual(["10:00", "10:30", "11:00", "11:30", "14:00", "15:00"]);
    // 점심시간(12:00–14:00) 구간은 어떤 슬롯도 노출되지 않아야 한다.
    expect(slots).not.toContain("12:00");
    expect(slots).not.toContain("12:30");
    expect(slots).not.toContain("13:00");
    expect(slots).not.toContain("13:30");
  });
});
