import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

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

// 2026-06-03 = Wed. 7일 그리드: [Wed, Thu, Fri, Sat, Sun, Mon, Tue]
const FIXED_NOW = new Date("2026-06-03T09:00:00+09:00");

async function setup(opts: {
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>;
  initialSelectedDate?: string;
}) {
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: { list: [tarotistFixture] },
      tarotist_availability: { list: opts.availability },
    }),
  });
  const mod = await import("./consult");
  render(
    <mod.ConsultPage
      initialSelectedDate={opts.initialSelectedDate}
      initialSelectedTarotistId={tarotistFixture.id}
    />,
  );
  const grid = await screen.findByTestId("consult-date-grid", undefined, { timeout: 3000 });
  await waitFor(() => {
    expect(grid.querySelectorAll<HTMLButtonElement>("button").length).toBe(7);
  });
  // A calendar exists while weekly/date-specific availability is still loading.
  // Waiting for an absent time filter can succeed in that transient state.
  // Observe the actual configured closed days before checking the selection.
  const availableWeekdays = new Set(opts.availability.map((rule) => rule.day_of_week));
  await waitFor(() => {
    const buttons = grid.querySelectorAll<HTMLButtonElement>("button");
    for (let index = 0; index < buttons.length; index++) {
      if (!availableWeekdays.has((FIXED_NOW.getDay() + index) % 7)) {
        expect(buttons[index]).toHaveTextContent("휴무");
        expect(buttons[index]).toBeDisabled();
      }
    }
  });
  return grid;
}

describe("/consult day-off notice text accuracy", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("labels an unavailable date and clears its invalid injected selection", async () => {
    // 초기 선택일: Fri(휴무). 가용은 Wed/Thu 만.
    const grid = await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-05",
    });

    await waitFor(() => expect(screen.queryByTestId("consult-time-from")).not.toBeInTheDocument());
    const friday = grid.querySelectorAll<HTMLButtonElement>("button")[2];
    expect(friday).toHaveTextContent("휴무");
    expect(friday).toHaveAttribute("title", "이 날짜는 상담 가능한 시간이 없습니다");
    expect(friday).toBeDisabled();
    expect(screen.queryByRole("button", { name: /예약 접수하기/ })).not.toBeInTheDocument();
  });

  it("shows valid slots after clearing an unavailable injected date", async () => {
    const grid = await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-05",
    });

    // Invalid day-off selections are cleared instead of retaining unusable controls.
    expect(screen.queryByTestId("consult-time-from")).not.toBeInTheDocument();

    // Wed(grid[0]) 로 전환 — 안내 사라지고 슬롯 표시
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    fireEvent.click(buttons[0]);

    await waitFor(() => {
      expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId("slot-10:00")).toBeInTheDocument();
  });

  it("keeps no day-off notice when toggling between two valid dates", async () => {
    const grid = await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-03",
    });
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));

    // 처음부터 consult-dayoff-notice 없음
    expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
    expect(await screen.findByTestId("slot-10:00")).toBeInTheDocument();

    // Thu 로 전환 → 여전히 안내 없음
    fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId("slot-10:00")).toBeInTheDocument();

    // 다시 Wed 로 전환 → 여전히 안내 없음
    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId("slot-10:00")).toBeInTheDocument();
  });
});
