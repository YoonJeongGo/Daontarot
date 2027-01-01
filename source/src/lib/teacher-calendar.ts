import type { PreviewBooking } from "@/lib/schedule-preview";

export const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "확정",
  completed: "완료",
  cancelled: "취소",
  refunded: "환불",
};
export const formatYMD = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export type BookingInfo = PreviewBooking & {
  party_size: number | null;
  price: number | null;
};
export type CalendarBooking = BookingInfo & { booking_date: string; booking_time: string };
export type CalendarChange = {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: Partial<CalendarBooking>;
  old: Partial<CalendarBooking>;
};
type BookingMap = Map<string, BookingInfo>;

// Occupancy comes from the database. Display filters do not release booked starts.
function occupies(status?: string) {
  return !!status && status !== "cancelled";
}
function bookingKey(row: Partial<CalendarBooking>) {
  const { booking_date, booking_time } = row ?? {};
  return booking_date && booking_time ? `${booking_date} ${booking_time.slice(0, 5)}` : null;
}
export function indexBookings(rows: CalendarBooking[]): BookingMap {
  const map: BookingMap = new Map();
  for (const row of rows) {
    const key = bookingKey(row);
    if (!key || !occupies(row.status)) continue;
    const { status, depositor_name, duration_min, party_size, price } = row;
    map.set(key, { status, depositor_name, duration_min, party_size, price });
  }
  return map;
}

export function applyBookingChange(previous: BookingMap, change: CalendarChange): BookingMap {
  const next = new Map(previous);
  const oldKey = change.eventType === "INSERT" ? null : bookingKey(change.old);
  if (change.eventType === "DELETE") {
    if (oldKey) next.delete(oldKey);
    return next;
  }
  const row = change.new;
  const key = bookingKey(row);
  if (oldKey && occupies(change.old?.status) && (oldKey !== key || !occupies(row.status)))
    next.delete(oldKey);
  if (!key) return next;
  if (!row.status || !occupies(row.status)) {
    if (change.eventType === "UPDATE") next.delete(key);
    return next;
  }
  // Realtime updates may omit stored quote fields, especially after rescheduling.
  const info = (oldKey ? previous.get(oldKey) : undefined) ?? previous.get(key);
  next.set(key, {
    status: row.status,
    depositor_name: row.depositor_name ?? null,
    duration_min: row.duration_min ?? info?.duration_min ?? 30,
    party_size: row.party_size ?? info?.party_size ?? null,
    price: row.price ?? info?.price ?? null,
  });
  return next;
}

export type CalendarFilters = {
  depositorSearch: string;
  statusFilter: ReadonlySet<string> | null;
  availableOnly: boolean;
  timeFrom: string;
  timeTo: string;
};

function matchesBooking(status: string, depositor: string | null, filters: CalendarFilters) {
  const q = filters.depositorSearch.trim().toLowerCase();
  return (
    (!filters.statusFilter || filters.statusFilter.has(status)) &&
    (!q || (depositor ?? "").toLowerCase().includes(q))
  );
}
export function matchesSlot(
  time: string,
  available: boolean,
  booking: Pick<PreviewBooking, "status" | "depositor_name"> | null,
  filters: CalendarFilters,
) {
  if (filters.availableOnly && !available) return false;
  if (filters.timeFrom && time < filters.timeFrom) return false;
  if (filters.timeTo && time > filters.timeTo) return false;
  return booking
    ? matchesBooking(booking.status, booking.depositor_name, filters)
    : !filters.depositorSearch.trim();
}

/** The daily list includes bookings outside the displayed hours. */
export function bookingsOnDate(bookings: BookingMap, date: string, filters: CalendarFilters) {
  const list: Array<{ time: string } & BookingInfo> = [];
  if (!date || filters.availableOnly) return list;
  bookings.forEach((info, key) => {
    const [day, time] = key.split(" ");
    if (day === date && matchesBooking(info.status, info.depositor_name, filters))
      list.push({ time, ...info });
  });
  return list.sort((a, b) => a.time.localeCompare(b.time));
}
