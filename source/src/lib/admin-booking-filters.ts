import type { AdminBooking } from "@/lib/admin-booking-data";

export type BookingFilters = {
  search: string;
  tarotist: string;
  status: string;
  bookingFrom?: Date;
  bookingTo?: Date;
};

export type DepositFilters = BookingFilters & {
  reportFrom?: Date;
  reportTo?: Date;
  timeFrom: string;
  timeTo: string;
};

export const initialBookingFilters: BookingFilters = { search: "", tarotist: "all", status: "all" };
export const initialDepositFilters: DepositFilters = {
  ...initialBookingFilters,
  timeFrom: "",
  timeTo: "",
};

export function hasBookingFilters(filters: BookingFilters) {
  return !!(
    filters.bookingFrom ||
    filters.bookingTo ||
    filters.search.trim() ||
    filters.tarotist !== "all" ||
    filters.status !== "all"
  );
}

export function hasDepositFilters(filters: DepositFilters) {
  return !!(
    hasBookingFilters(filters) ||
    filters.reportFrom ||
    filters.reportTo ||
    filters.timeFrom ||
    filters.timeTo
  );
}

export function reportTime(booking: AdminBooking) {
  return booking.deposit_reported_at ?? booking.paid_at;
}

export function listDepositReports(bookings: AdminBooking[]) {
  return bookings
    .filter((b) => !!reportTime(b))
    .sort((a, b) => Date.parse(reportTime(b)!) - Date.parse(reportTime(a)!));
}

// 예약 날짜는 브라우저가 표시하는 현지 날짜와 비교한다.
function toDateKey(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function bookingMatcher({ bookingFrom, bookingTo, tarotist, status }: BookingFilters) {
  const from = bookingFrom ? toDateKey(bookingFrom) : null;
  const to = bookingTo ? toDateKey(bookingTo) : null;
  return (booking: AdminBooking) => {
    if (from && booking.booking_date < from) return false;
    if (to && booking.booking_date > to) return false;
    if (tarotist !== "all" && booking.tarotists?.name !== tarotist) return false;
    return status === "all" || booking.status === status;
  };
}

function searchFields(booking: AdminBooking) {
  return [
    booking.profiles?.display_name ?? "",
    booking.depositor_name ?? "",
    booking.deposit_note ?? "",
  ];
}

export function filterBookings(bookings: AdminBooking[], filters: BookingFilters) {
  const matches = bookingMatcher(filters);
  const query = filters.search.trim().toLowerCase();
  return bookings.filter((b) => {
    if (!matches(b)) return false;
    if (!query) return true;
    return [...searchFields(b), b.tarotists?.name ?? ""].join(" ").toLowerCase().includes(query);
  });
}

function normalizeTime(time: string) {
  if (!time) return "";
  const hhmm = time.slice(0, 5);
  return hhmm.indexOf(":") === 1 ? "0" + hhmm : hhmm;
}

export function filterDepositReports(reports: AdminBooking[], filters: DepositFilters) {
  const matches = bookingMatcher(filters);
  const query = filters.search.trim().toLowerCase();
  const { reportFrom, reportTo, timeFrom, timeTo } = filters;
  const from = reportFrom ? new Date(reportFrom).setHours(0, 0, 0, 0) : null;
  const to = reportTo ? new Date(reportTo).setHours(23, 59, 59, 999) : null;
  return reports.filter((b) => {
    if (!matches(b)) return false;
    const reportedAt = reportTime(b);
    if (!reportedAt) return false;
    const timestamp = Date.parse(reportedAt);
    if (from !== null && timestamp < from) return false;
    if (to !== null && timestamp > to) return false;
    if (timeFrom && normalizeTime(b.booking_time) < timeFrom) return false;
    if (timeTo && normalizeTime(b.booking_time) > timeTo) return false;
    return !query || searchFields(b).join(" ").toLowerCase().includes(query);
  });
}
