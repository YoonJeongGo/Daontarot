import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * Calendar gray-out coverage for `/consult` step 2.
 *
 * The week grid in `consult.tsx` disables a cell when either:
 *   - `isPast`         = `key < todayKey`              (past calendar day)
 *   - `noAvailability` = the tarotist has no availability row for that
 *                        day-of-week (DOW)
 *
 * UI reachability note for `isPast`:
 *   The previous-week chevron is disabled at `weekOffset === 0` and the
 *   grid always starts at `today`, so past dates never render via normal
 *   navigation. The cases below pin the noAvailability path (the only one
 *   a user can actually hit) and assert that today itself stays enabled
 *   when its DOW is available — which is the regression guarantee that
 *   the `isPast` predicate does not false-positive the current day.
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

// 2026-06-03T12:00:00Z is Wednesday in both UTC and KST.
// The separate early-morning regression below catches UTC/local key drift.
const FIXED_NOW = new Date("2026-06-03T12:00:00Z");

async function setupAtDateStep(
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
    is_active?: boolean;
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
  render(<mod.ConsultPage />);

  // Pick the tarotist so step 2 mounts and the availability query fires.
  const card = await screen.findByRole("button", { name: /다온/ }, { timeout: 3000 });
  fireEvent.click(card);

  const grid = await screen.findByTestId("consult-date-grid", undefined, { timeout: 3000 });
  // Wait for the async availability fetch to flush into state — until then
  // `availability.length === 0` and the noAvailability branch is skipped.
  await waitFor(() => {
    expect(grid.querySelectorAll<HTMLButtonElement>("button").length).toBe(7);
  });
  return grid;
}

describe("/consult calendar gray-out", () => {
  beforeEach(() => {
    // `shouldAdvanceTime` keeps microtasks/timers running so React's
    // async state updates (availability fetch → setState) still flush
    // under fake timers. Without it, `waitFor` deadlocks.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps displayed calendar dates aligned with local keys after midnight", async () => {
    // Pin local midnight rather than an absolute instant: the route displays
    // local weekdays in every runner TZ. In KST the UTC date is still June 2,
    // so the original UTC-sliced key incorrectly disabled today's June 3 cell.
    vi.setSystemTime(new Date(2026, 5, 3, 0, 30));
    const grid = await setupAtDateStep([
      { day_of_week: 3, start_time: "10:00", end_time: "11:00", slot_duration_min: 30 },
      { day_of_week: 4, start_time: "14:00", end_time: "15:00", slot_duration_min: 30 },
    ]);
    const buttons = grid.querySelectorAll<HTMLButtonElement>("button");
    expect(buttons[0]).toHaveTextContent("수");
    expect(buttons[0]).toBeEnabled();
    fireEvent.click(buttons[0]);
    expect(await screen.findByTestId("slot-10:00")).toBeEnabled();
    expect(screen.queryByTestId("slot-14:00")).not.toBeInTheDocument();

    fireEvent.click(buttons[1]);
    expect(await screen.findByTestId("slot-14:00")).toBeEnabled();
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
  });

  it("disables days whose weekday is not in the tarotist's availability", async () => {
    // Wed (3) + Fri (5) available. Other DOWs in the visible week (Thu/Sat/
    // Sun/Mon/Tue) should be disabled and labelled "휴무".
    const grid = await setupAtDateStep([
      { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      { day_of_week: 5, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
    ]);

    await waitFor(() => {
      const dayoffLabels = grid.querySelectorAll("span");
      // Five DOWs are off; each disabled cell renders a "휴무" sub-label.
      const dayoffCount = Array.from(dayoffLabels).filter((s) => s.textContent === "휴무").length;
      expect(dayoffCount).toBe(5);
    });

    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    // Grid starts at today (Wed) and walks +6 days.
    // Index → DOW: 0=Wed, 1=Thu, 2=Fri, 3=Sat, 4=Sun, 5=Mon, 6=Tue.
    expect(buttons[0].disabled).toBe(false); // Wed — available + today
    expect(buttons[1].disabled).toBe(true); // Thu — 휴무
    expect(buttons[2].disabled).toBe(false); // Fri — available
    expect(buttons[3].disabled).toBe(true); // Sat
    expect(buttons[4].disabled).toBe(true); // Sun
    expect(buttons[5].disabled).toBe(true); // Mon
    expect(buttons[6].disabled).toBe(true); // Tue

    // The disabled cells carry the noAvailability tooltip, never the past-date
    // one — proving the two reasons stay distinct in the rendered UI.
    expect(buttons[1].getAttribute("title")).toBe("이 날짜는 상담 가능한 시간이 없습니다");
    expect(buttons[0].getAttribute("title")).toBeNull();
  });

  it("keeps every cell enabled when availability covers all 7 weekdays", async () => {
    // Regression for `isPast`: today is included in the grid as index 0; with
    // full-week availability no cell should disable, proving `key < todayKey`
    // returns false for the current day (no off-by-one).
    const grid = await setupAtDateStep(
      [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
        day_of_week: dow,
        start_time: "10:00",
        end_time: "18:00",
        slot_duration_min: 30,
      })),
    );

    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    for (const b of buttons) {
      expect(b.disabled).toBe(false);
    }
    expect(grid.textContent).not.toContain("휴무");
  });

  it("does not disable any cell while availability is still loading (empty list)", async () => {
    // Guardrail: the disable branch requires `availability.length > 0`, so a
    // pre-load empty list must NOT gray out the entire week. This prevents
    // a flash-of-disabled-calendar regression.
    const grid = await setupAtDateStep([]);
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    for (const b of buttons) {
      expect(b.disabled).toBe(false);
    }
  });
});
