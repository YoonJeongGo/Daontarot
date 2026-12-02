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
    const buttons = grid.querySelectorAll<HTMLButtonElement>("button");
    expect(buttons.length).toBe(7);
    // Both scenarios open Wednesday/Thursday and close Friday. A disabled
    // Friday alone also matches the pending state, when every day is disabled.
    expect(buttons[0]).toBeEnabled();
    expect(buttons[1]).toBeEnabled();
    expect(buttons[2]).toBeDisabled();
    expect(buttons[2]).toHaveAttribute("title", "이 날짜는 상담 가능한 시간이 없습니다");
  });
  return grid;
}

describe("/consult day-off ↔ valid toggle sync", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("restores empty enabled time controls after an invalid day-off selection is cleared", async () => {
    // 초기 선택일: Fri(휴무). 가용은 Wed/Thu 만.
    const grid = await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-05",
    });

    // Invalid dates are cleared; no time can be selected or booked.
    // Clearing the invalid initial selection is an effect of the loaded rules.
    await waitFor(() => {
      expect(screen.queryByTestId("consult-time-from")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /예약 접수하기/ })).not.toBeInTheDocument();
    });
    expect(grid.querySelectorAll<HTMLButtonElement>("button")[2]).toBeDisabled();

    // Wed(grid[0]) 로 전환 → 안내 사라지고 입력 활성화
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    fireEvent.click(buttons[0]);

    await waitFor(() => {
      expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
    });
    expect((screen.getByTestId("consult-time-from") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByTestId("consult-time-to") as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
  });

  it("resets filters and selected time on valid-date changes and rejects day-off clicks", async () => {
    // 가용: Wed/Thu. Fri 는 그리드에서 disabled 라 직접 클릭 불가 →
    // initialSelectedDate 로 휴무로 진입 → 유효일(Wed) 선택 → 다시 휴무로
    // 진입할 수는 없으므로, 대신 두 유효일(Wed↔Thu)을 반복 전환하며
    // 안내가 켜지지 않고 컨트롤 상태가 매번 깨끗하게 동기화되는지 확인.
    const grid = await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-03",
    });
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));

    // 슬롯 선택 + 시간 필터 설정
    fireEvent.click(screen.getByTestId("slot-10:00"));
    fireEvent.change(screen.getByTestId("consult-time-from"), { target: { value: "11:00" } });

    // A disabled Friday cannot replace the valid Wednesday selection.
    expect(buttons[2]).toBeDisabled();
    fireEvent.click(buttons[2]);
    expect(screen.getByTestId("consult-time-from")).toHaveValue("11:00");

    // Thu 로 전환 → 안내 없음, 필터/선택 시간 초기화
    fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect((screen.getByTestId("consult-time-from") as HTMLInputElement).value).toBe("");
    });
    expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /예약 접수하기/ })).not.toBeInTheDocument();

    // 다시 Wed 로 → 마찬가지로 깨끗
    fireEvent.change(screen.getByTestId("consult-time-to"), { target: { value: "13:00" } });
    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect((screen.getByTestId("consult-time-to") as HTMLInputElement).value).toBe("");
    });
    expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();
    expect((screen.getByTestId("consult-time-from") as HTMLInputElement).disabled).toBe(false);
  });
});
