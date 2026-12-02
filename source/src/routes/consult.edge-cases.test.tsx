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

// 2026-06-03 (Wed) 고정 — 다음 7일 안에 Wed(3)·Thu(4) 둘 다 포함된다.
const FIXED_NOW = new Date("2026-06-03T12:00:00Z");

async function setup(opts: {
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>;
  initialSelectedDate?: string;
  occupied?: string[];
}) {
  const client = makeSupabaseClient({
    tarotists: { list: [tarotistFixture] },
    tarotist_availability: { list: opts.availability },
  });
  const baseRpc = client.rpc;
  client.rpc = async (name, params) => {
    if (name !== "get_booked_slots" || !opts.occupied) return baseRpc(name, params);
    const from = params?._time_from;
    const to = params?._time_to;
    // Same inclusive bounds as private.get_booked_slots, for known occupied starts.
    const starts = opts.occupied.filter(
      (start) => (from == null || start >= String(from)) && (to == null || start <= String(to)),
    );
    return { data: starts.map((booking_time) => ({ booking_time })), error: null };
  };
  installRouteHarness({ reset: true, auth: { user: null }, supabase: client });
  const mod = await import("./consult");
  render(
    <mod.ConsultPage
      initialSelectedDate={opts.initialSelectedDate}
      initialSelectedTarotistId={tarotistFixture.id}
    />,
  );
  await screen.findByTestId("consult-date-grid", undefined, { timeout: 3000 });
}

describe("/consult edge cases", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a notice when the tarotist has zero availability rows", async () => {
    await setup({ availability: [] });
    await waitFor(() => {
      expect(screen.getByTestId("consult-no-availability-notice")).toBeInTheDocument();
    });
  });

  it("shows an inline error and disables filtering when timeFrom > timeTo", async () => {
    vi.setSystemTime(new Date("2026-06-03T00:00:00Z")); // KST 09:00; the tested slots are future.
    // Wed (DOW 3) covers 2026-06-03; slots 10:00–17:30 every 30min.
    await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-03",
    });

    const timeFrom = (await screen.findByTestId("consult-time-from")) as HTMLInputElement;
    const timeTo = (await screen.findByTestId("consult-time-to")) as HTMLInputElement;

    fireEvent.change(timeFrom, { target: { value: "17:00" } });
    fireEvent.change(timeTo, { target: { value: "10:00" } });

    await waitFor(() => {
      expect(screen.getByTestId("consult-time-range-invalid")).toBeInTheDocument();
    });
    // 잘못된 범위에서는 필터를 우회 — 모든 슬롯이 그대로 노출되어야 한다.
    expect(screen.getByTestId("slot-10:00")).toBeInTheDocument();
    expect(screen.getByTestId("slot-17:00")).toBeInTheDocument();
  });

  it("never makes an occupied start selectable when reversing the time bounds", async () => {
    vi.setSystemTime(new Date("2026-06-03T00:00:00Z")); // 09:00 in Korea
    await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      occupied: ["13:00:00"],
      initialSelectedDate: "2026-06-03",
    });
    await screen.findByTestId("slot-10:00");
    expect(screen.queryByTestId("slot-13:00")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("consult-time-from"), { target: { value: "17:00" } });
    await screen.findByTestId("slot-17:00");
    fireEvent.change(screen.getByTestId("consult-time-to"), { target: { value: "10:00" } });
    await screen.findByTestId("consult-time-range-invalid");
    await screen.findByTestId("slot-10:00");
    expect(screen.getByTestId("slot-17:00")).toBeInTheDocument();
    expect(screen.queryByTestId("slot-13:00")).not.toBeInTheDocument();
  });

  it("an invalid filter never restores slots already in the past", async () => {
    await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-03",
    });
    fireEvent.change(await screen.findByTestId("consult-time-from"), {
      target: { value: "17:00" },
    });
    fireEvent.change(await screen.findByTestId("consult-time-to"), { target: { value: "10:00" } });
    await screen.findByTestId("consult-time-range-invalid");
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    expect(screen.queryByTestId("slot-17:00")).not.toBeInTheDocument();
  });

  it("resets timeFrom/timeTo when the selected date changes", async () => {
    // Wed(3) + Thu(4) 모두 가용 — 7일 그리드에 둘 다 들어간다.
    await setup({
      availability: [
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ],
      initialSelectedDate: "2026-06-03",
    });

    const timeFrom = (await screen.findByTestId("consult-time-from")) as HTMLInputElement;
    const timeTo = (await screen.findByTestId("consult-time-to")) as HTMLInputElement;
    fireEvent.change(timeFrom, { target: { value: "13:00" } });
    fireEvent.change(timeTo, { target: { value: "15:00" } });
    expect(timeFrom.value).toBe("13:00");
    expect(timeTo.value).toBe("15:00");

    // Pick Thursday (next day) from the grid.
    const grid = screen.getByTestId("consult-date-grid");
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>("button"));
    // FIXED_NOW = Wed 6/3 → grid[0]=Wed, grid[1]=Thu.
    fireEvent.click(buttons[1]);

    await waitFor(() => {
      const tf = screen.getByTestId("consult-time-from") as HTMLInputElement;
      const tt = screen.getByTestId("consult-time-to") as HTMLInputElement;
      expect(tf.value).toBe("");
      expect(tt.value).toBe("");
    });
  });
});
