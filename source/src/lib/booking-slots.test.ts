import { describe, expect, it, vi } from "vitest";
import {
  generateSlots,
  isPastBookingSlot,
  isValidDateKey,
  kstParts,
  loadAvailableSlots,
  applyDateAvailability,
} from "./booking-slots";

describe("shared booking slots", () => {
  it("uses Asia/Seoul regardless of the host timezone offset", () => {
    const now = new Date("2026-10-25T15:05:00Z");
    const offset = vi.spyOn(Date.prototype, "getTimezoneOffset");
    for (const value of [-540, 0, 480]) {
      offset.mockReturnValue(value);
      expect(kstParts(now)).toMatchObject({ dateKey: "2026-10-26", time: "00:05" });
    }
    offset.mockRestore();
    expect(isPastBookingSlot("2026-10-26", "00:05", now)).toBe(true);
    expect(isPastBookingSlot("2026-10-26", "00:06", now)).toBe(false);
    expect(isPastBookingSlot("2026-10-25", "23:59", now)).toBe(true);
  });
  it("validates calendar dates and rejects invalid slot steps without looping", () => {
    expect(isValidDateKey("2026-02-30")).toBe(false);
    expect(isValidDateKey("2028-02-29")).toBe(true);
    for (const step of [0, -1, NaN, 2, 300])
      expect(generateSlots("09:00", "10:00", step)).toEqual([]);
    expect(generateSlots("9:00", "10:00", 15, 30)).toEqual(["09:00", "09:15", "09:30"]);
    expect(generateSlots("9:00", "10:00", 15, 60)).toEqual(["09:00"]);
  });
  it("uses canonical database rules and preserves past/occupied outcomes", async () => {
    const client = {
      from: vi.fn(() => {
        throw new Error("Public availability must use the guarded canonical RPC");
      }),
      rpc: vi.fn().mockResolvedValue({
        data: [
          { time: "09:00:00", available: false, past: true, booked: false },
          { time: "09:30:00", available: true, past: false, booked: false },
          { time: "10:00:00", available: false, past: false, booked: true },
        ],
        error: null,
      }),
    };
    const result = await loadAvailableSlots(
      client,
      "fixture",
      "2026-10-26",
      new Date("2026-10-26T00:00:00Z"),
    );
    expect(client.rpc).toHaveBeenCalledWith("get_available_booking_slots", {
      _tarotist_id: "fixture",
      _booking_date: "2026-10-26",
      _duration_min: 30,
    });
    expect(client.from).not.toHaveBeenCalled();
    expect(result.slots).toEqual([
      { time: "09:00", available: false, past: true, booked: false },
      { time: "09:30", available: true, past: false, booked: false },
      { time: "10:00", available: false, past: false, booked: true },
    ]);
  });
  it("fails closed on missing RPC, malformed response and invalid duration", async () => {
    await expect(
      loadAvailableSlots(
        { rpc: async () => ({ data: null, error: { message: "missing RPC" } }) },
        "fixture",
        "2099-01-05",
      ),
    ).rejects.toThrow(/Failed/);
    await expect(
      loadAvailableSlots(
        { rpc: async () => ({ data: [{ time: "10:00" }], error: null }) },
        "fixture",
        "2099-01-05",
      ),
    ).rejects.toThrow(/Invalid/);
    await expect(loadAvailableSlots({}, "fixture", "2099-01-05", new Date(), 31)).rejects.toThrow(
      /duration/,
    );
  });
  it("previews date override, closure precedence and complete-duration partial blocks", () => {
    const weekly = [
      { day_of_week: 1, start_time: "09:00", end_time: "12:00", slot_duration_min: 30 },
    ];
    const override = {
      kind: "override" as const,
      start_time: "18:00",
      end_time: "21:00",
      slot_duration_min: 30,
    };
    const blocked = {
      kind: "blocked" as const,
      start_time: "19:00",
      end_time: "20:00",
      slot_duration_min: 30,
    };
    expect(applyDateAvailability(weekly, [override, blocked], 1, 60)).toEqual(["18:00", "20:00"]);
    expect(
      applyDateAvailability(
        weekly,
        [
          override,
          blocked,
          { kind: "closed", start_time: null, end_time: null, slot_duration_min: 30 },
        ],
        1,
        60,
      ),
    ).toEqual([]);
    expect(applyDateAvailability(weekly, [], 2)).toEqual([]);
  });
});
