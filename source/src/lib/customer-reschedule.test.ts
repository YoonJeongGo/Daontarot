import { describe, expect, it, vi } from "vitest";
import { applyBookingEvent, type AccountBooking } from "./account-bookings";
import {
  alreadyRequested,
  priceChanged,
  rescheduleErrorMessage,
  rescheduleFields,
  slotProblem,
} from "./customer-reschedule";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const booking = {
  id: "one",
  user_id: "owner",
  tarotist_id: "reader",
  status: "confirmed",
  booking_date: "2099-02-20",
  booking_time: "13:00:00",
  price: 120000,
  party_size: 2,
  duration_min: 60,
  paid_at: "2026-12-01T00:00:00Z",
  pending_reschedule_date: "2099-02-22",
  pending_reschedule_time: "14:30:00",
  reschedule_status: "pending",
  tarotists: null,
} as const;

describe("customer schedule change", () => {
  it("only changes the requested fields of a confirmed booking", () => {
    expect(rescheduleFields("confirmed", "2099-02-23", "10:00")).toEqual({
      pending_reschedule_date: "2099-02-23",
      pending_reschedule_time: "10:00",
      reschedule_requested_at: expect.any(String),
      reschedule_status: "pending",
    });
    expect(rescheduleFields("pending_payment", "2099-02-23", "10:00")).toEqual({
      booking_date: "2099-02-23",
      booking_time: "10:00",
    });
  });

  it("suppresses only a matching pending approval, including SQL times with seconds", () => {
    expect(alreadyRequested(booking, "2099-02-22", "14:30")).toBe(true);
    expect(alreadyRequested(booking, "2099-02-22", "15:00")).toBe(false);
    expect(
      alreadyRequested({ ...booking, reschedule_status: "rejected" }, "2099-02-22", "14:30"),
    ).toBe(false);
  });

  it("checks the full quote without treating an unavailable quote as a free session", () => {
    expect(priceChanged(booking, 30000)).toBe(false);
    expect(priceChanged(booking, 35000)).toBe(true);
    expect(priceChanged(booking, null)).toBe(false);
  });

  it.each([
    ["2099-02-30", "14:00", "invalid"],
    ["2001-10-20", "14:00", "past"],
    ["2099-02-20", "13:00", "same"],
    ["2099-02-21", "13:00", "booked"],
    ["2099-02-21", "16:30", "unavailable"],
    ["2099-02-21", "14:00", null],
  ])("validates %s at %s before a write", (date, time, expected) => {
    expect(
      slotProblem({ booking, date, time, daySlots: ["13:00", "14:00"], bookedTimes: ["13:00"] }),
    ).toBe(expected);
  });

  it("shares conflict guidance while retaining the caller's general error", () => {
    const conflict = rescheduleErrorMessage("bookings_unique_active_slot", "변경 실패");
    expect(conflict).toBe(rescheduleErrorMessage("time no longer available", "일정 변경 실패"));
    expect(rescheduleErrorMessage("in the past", "변경 실패")).toContain("지난 시간");
    expect(rescheduleErrorMessage(undefined, "일정 변경 실패")).toBe("일정 변경 실패");
  });
});

it("late counselor details cannot undo a newer cancellation or resurrect a removed booking", () => {
  const inserted = applyBookingEvent([], { kind: "upsert", row: booking });
  const cancelled: AccountBooking = { ...booking, status: "cancelled", refund_amount: 120000 };
  const updated = applyBookingEvent(inserted, { kind: "upsert", row: cancelled });
  const details = {
    kind: "counselor",
    id: booking.id,
    tarotists: { name: "가온", title: "선생님" },
  } as const;
  expect(applyBookingEvent(updated, details)).toEqual([
    { ...cancelled, tarotists: details.tarotists },
  ]);
  const removed = applyBookingEvent(updated, { kind: "remove", id: booking.id });
  expect(applyBookingEvent(removed, details)).toEqual([]);
  expect(inserted[0].status).toEqual("confirmed");
});
