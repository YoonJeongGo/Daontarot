import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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

const FIXED_NOW = new Date("2026-06-03T09:00:00+09:00");

async function setupAtDateStep(
  initialSelectedDate: string,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
) {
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
      initialSelectedDate={initialSelectedDate}
      initialSelectedTarotistId={tarotistFixture.id}
    />,
  );

  // Wait for the async availability fetch to flush into state.
  const grid = await screen.findByTestId("consult-date-grid", undefined, { timeout: 3000 });
  await waitFor(() => {
    expect(grid.querySelectorAll<HTMLButtonElement>("button").length).toBe(7);
  });
  return grid;
}

describe("/consult day-off selection", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears an injected day-off date and prevents booking until a valid date is chosen", async () => {
    const grid = await setupAtDateStep("2026-06-05", [
      { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
    ]);
    const friday = grid.querySelectorAll<HTMLButtonElement>("button")[2];
    await waitFor(() => {
      expect(friday).toHaveTextContent("휴무");
      expect(friday).toBeDisabled();
      expect(screen.queryByTestId("consult-time-from")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("consult-time-to")).not.toBeInTheDocument();
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /예약 접수하기/ })).not.toBeInTheDocument();
    expect(friday).toBeDisabled();
    expect(friday).toHaveTextContent("휴무");
    expect(friday).toHaveAttribute("title", "이 날짜는 상담 가능한 시간이 없습니다");
  });

  it("keeps controls enabled and shows slots when selected date is available", async () => {
    // 2026-06-04 is Thursday (DOW 4). Availability covers Thursday.
    await setupAtDateStep("2026-06-04", [
      { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
    ]);

    // No day-off notice.
    expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();

    // Time filter inputs are enabled.
    const slot = await screen.findByTestId("slot-10:00");
    const timeFrom = screen.getByTestId("consult-time-from") as HTMLInputElement;
    const timeTo = screen.getByTestId("consult-time-to") as HTMLInputElement;
    expect(timeFrom.disabled).toBe(false);
    expect(timeTo.disabled).toBe(false);

    // Slots are rendered and selectable.
    expect(slot).toBeInTheDocument();
    expect((slot as HTMLButtonElement).disabled).toBe(false);
  });
});
