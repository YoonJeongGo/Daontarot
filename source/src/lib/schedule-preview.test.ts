import { describe, expect, it, vi } from "vitest";
import {
  bookingOverlappingStart,
  loadCounselorSchedulePreview,
  type PreviewBooking,
} from "./schedule-preview";

const ownerBookings = new Map<string, PreviewBooking>([
  ["2026-10-28 10:00", { status: "confirmed", depositor_name: "합성 예약자", duration_min: 60 }],
  ["2026-10-28 11:00", { status: "cancelled", depositor_name: "취소 합성", duration_min: 30 }],
]);

describe("counselor preview uses canonical booking availability", () => {
  it("matches overlapping starts and half-open interval boundaries, excludes cancelled bookings", () => {
    expect(bookingOverlappingStart(ownerBookings, "2026-10-28", "09:30")).toBeNull();
    expect(bookingOverlappingStart(ownerBookings, "2026-10-28", "10:30")?.depositor_name).toBe(
      "합성 예약자",
    );
    expect(bookingOverlappingStart(ownerBookings, "2026-10-28", "11:00")).toBeNull();
    expect(bookingOverlappingStart(ownerBookings, "2026-10-29", "10:30")).toBeNull();
  });
  it("honors server closure/override results instead of reconstructing weekly hours", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [{ time: "18:00:00", available: true, past: false, booked: false }],
        error: null,
      });
    await expect(
      loadCounselorSchedulePreview({ rpc }, "counselor", "2026-10-28", ownerBookings),
    ).resolves.toEqual([]);
    const reopened = await loadCounselorSchedulePreview(
      { rpc },
      "counselor",
      "2026-10-28",
      ownerBookings,
    );
    expect(reopened.map((slot) => slot.time)).toEqual(["18:00"]);
    expect(rpc).toHaveBeenCalledWith("get_available_booking_slots", {
      _tarotist_id: "counselor",
      _booking_date: "2026-10-28",
      _duration_min: 30,
    });
  });
  it("uses a 30-minute consultation duration even when starts have a different interval", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        { time: "10:00:00", available: false, past: false, booked: true },
        { time: "10:30:00", available: false, past: false, booked: true },
        { time: "11:00:00", available: false, past: true, booked: false },
        { time: "11:15:00", available: true, past: false, booked: false },
      ],
      error: null,
    });
    const rows = await loadCounselorSchedulePreview(
      { rpc },
      "counselor",
      "2026-10-28",
      ownerBookings,
    );
    expect(rows[1].booking?.depositor_name).toBe("합성 예약자");
    expect(rows[2]).toMatchObject({ available: false, past: true, booking: null });
    expect(rows[3]).toMatchObject({ available: true, duration: 30 });
  });
  it("does not invent availability or names when occupied details are not readable", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ time: "12:00", available: false, past: false, booked: true }],
      error: null,
    });
    const [row] = await loadCounselorSchedulePreview(
      { rpc },
      "counselor",
      "2026-10-28",
      ownerBookings,
    );
    expect(row).toMatchObject({
      available: false,
      booking: { status: "occupied", depositor_name: null },
    });
  });
  it("fails closed on missing RPC or malformed response", async () => {
    await expect(
      loadCounselorSchedulePreview(
        { rpc: async () => ({ data: null, error: { message: "unavailable" } }) },
        "counselor",
        "2026-10-28",
        ownerBookings,
      ),
    ).rejects.toThrow("Failed to load");
    await expect(
      loadCounselorSchedulePreview(
        { rpc: async () => ({ data: [{ time: "11:00", available: true }], error: null }) },
        "counselor",
        "2026-10-28",
        ownerBookings,
      ),
    ).rejects.toThrow("Invalid available-slot response");
  });
});
