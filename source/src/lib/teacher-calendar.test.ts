import { describe, expect, it } from "vitest";
import {
  applyBookingChange,
  bookingsOnDate,
  indexBookings,
  matchesSlot,
  type CalendarBooking,
  type CalendarFilters,
} from "./teacher-calendar";
import { buildCalendarRows, filterCalendarRows } from "./teacher-schedule-export";
import type { SchedulePreviewSlot } from "./schedule-preview";

const booking: CalendarBooking = {
  booking_date: "2028-02-29",
  booking_time: "10:00:00",
  status: "confirmed",
  depositor_name: "Test 상담",
  duration_min: 60,
  party_size: 3,
  price: 47000,
};
const filters: CalendarFilters = {
  depositorSearch: "",
  availableOnly: false,
  timeFrom: "",
  timeTo: "",
  statusFilter: null,
};

describe("teacher calendar realtime changes", () => {
  it("moves a booking across days with its stored terms, leaving the snapshot untouched", () => {
    const before = indexBookings([booking]);
    const next = applyBookingChange(before, {
      eventType: "UPDATE",
      old: booking,
      new: { booking_date: "2028-03-01", booking_time: "12:00:00", status: "completed" },
    });
    expect([...before.keys()]).toEqual(["2028-02-29 10:00"]);
    expect([...next.keys()]).toEqual(["2028-03-01 12:00"]);
    expect(next.get("2028-03-01 12:00")).toMatchObject({
      duration_min: 60,
      party_size: 3,
      price: 47000,
      status: "completed",
    });
  });
  it("removes cancellations, restores reconfirmations and handles deletes", () => {
    const cancelled = { ...booking, status: "cancelled" };
    const released = applyBookingChange(indexBookings([booking]), {
      eventType: "UPDATE",
      old: booking,
      new: cancelled,
    });
    expect(released.size).toBe(0);
    const restored = applyBookingChange(released, {
      eventType: "UPDATE",
      old: cancelled,
      new: booking,
    });
    expect(restored).toEqual(indexBookings([booking]));
    expect(applyBookingChange(restored, { eventType: "DELETE", old: booking, new: {} }).size).toBe(
      0,
    );
  });
  it("retains occupied completed starts regardless of optional display filters", () => {
    const row = { ...booking, status: "completed" };
    const inserted = applyBookingChange(new Map(), { eventType: "INSERT", old: {}, new: row });
    expect(inserted).toEqual(indexBookings([row]));
    expect(
      bookingsOnDate(inserted, booking.booking_date, {
        ...filters,
        statusFilter: new Set(["confirmed"]),
      }),
    ).toHaveLength(0);
    expect(inserted.size).toBe(1);
  });
});

describe("teacher calendar and schedule exports", () => {
  const slots: SchedulePreviewSlot[] = [
    { time: "09:00", duration: 30, past: true, available: false, booking: null },
    { time: "10:00", duration: 30, past: false, available: false, booking },
    { time: "11:00", duration: 30, past: false, available: true, booking: null },
  ];
  const day = new Date(2028, 1, 29);
  const mapped = indexBookings([
    booking,
    { ...booking, booking_time: "08:00:00" },
    { ...booking, booking_date: "2028-03-01" },
  ]);
  const rows = buildCalendarRows(day, slots, mapped);
  it("includes out-of-hours bookings once and excludes other dates", () => {
    expect(rows.map(({ time, status }) => [time, status])).toEqual([
      ["08:00", "확정"],
      ["09:00", "지난 시간"],
      ["10:00", "확정"],
      ["11:00", "가용"],
    ]);
    expect(rows[0]).toMatchObject({ date: "2028-02-29", dayName: "화", duration: 60 });
  });
  it("limits displayed starts and exported rows to the same inclusive interval while keeping the daily booking list", () => {
    const byName = { ...filters, timeFrom: "10:00", timeTo: "10:00", depositorSearch: " TEST " };
    expect(
      slots.filter((s) => matchesSlot(s.time, s.available, s.booking, byName)).map((s) => s.time),
    ).toEqual(["10:00"]);
    expect(filterCalendarRows(rows, byName).map((s) => s.time)).toEqual(["10:00"]);
    expect(bookingsOnDate(mapped, booking.booking_date, byName).map((s) => s.time)).toEqual([
      "08:00",
      "10:00",
    ]);
  });
  it("keeps only future free starts in available-only exports", () => {
    expect(
      filterCalendarRows(rows, { ...filters, availableOnly: true }).map((s) => s.time),
    ).toEqual(["11:00"]);
  });
});
