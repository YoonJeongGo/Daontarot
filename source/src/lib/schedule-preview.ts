import { loadAvailableSlots, normalizeTime } from "./booking-slots";

export type PreviewBooking = {
  status: string;
  depositor_name: string | null;
  duration_min: number;
};
export type SchedulePreviewSlot = {
  time: string;
  duration: number;
  available: boolean;
  past: boolean;
  booking: PreviewBooking | null;
};

/** Match intervals, not just equal starts: a 60-minute reservation occupies two 30-minute starts. */
export function bookingOverlappingStart(
  bookings: Map<string, PreviewBooking>,
  date: string,
  time: string,
  duration = 30,
) {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const start = minutes(time);
  for (const [key, booking] of bookings) {
    const [bookingDate, rawTime] = key.split(" ");
    const bookingTime = normalizeTime(rawTime ?? "");
    if (bookingDate !== date || !bookingTime || booking.status === "cancelled") continue;
    const from = minutes(bookingTime);
    if (from < start + duration && from + booking.duration_min > start) return booking;
  }
  return null;
}

/** The same database RPC used by other booking clients decides hours, exceptions and occupancy. */
export async function loadCounselorSchedulePreview(
  client: unknown,
  tarotistId: string,
  date: string,
  bookings: Map<string, PreviewBooking>,
  now = new Date(),
): Promise<SchedulePreviewSlot[]> {
  const result = await loadAvailableSlots(client, tarotistId, date, now, 30);
  return result.slots.map((slot) => ({
    time: slot.time,
    duration: 30,
    available: slot.available,
    past: slot.past,
    booking: slot.booked
      ? (bookingOverlappingStart(bookings, date, slot.time) ?? {
          status: "occupied",
          depositor_name: null,
          duration_min: 30,
        })
      : null,
  }));
}
