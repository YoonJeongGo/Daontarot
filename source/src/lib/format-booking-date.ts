/**
 * Timezone-independent formatter for booking dates.
 *
 * Input  : "YYYY-MM-DD" string (the format used by Postgres `date` columns
 *          and the booking_date / pending_reschedule_date fields).
 * Output : "M월 D일 (요일)"  — Korean month/day with single-char weekday.
 *
 * Implementation notes:
 *  - DOES NOT construct a `Date` object. `new Date("YYYY-MM-DD")` is parsed
 *    as UTC midnight, so `.getDate()` / `.getDay()` shift depending on the
 *    runtime's local timezone. That broke the booking UI for users west of
 *    UTC. This util parses the integer components directly and computes the
 *    weekday with Sakamoto's algorithm (valid for Gregorian dates ≥ 1582).
 *  - Invalid input falls back to the raw string so callers never crash.
 */

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/**
 * Validation rule (finalized):
 *   - Input MUST match the regex /^\d{4}-\d{2}-\d{2}$/ (no other separators,
 *     no missing leading zeros, no extra whitespace).
 *   - Year MUST be ≥ 1 (Sakamoto's algorithm is defined for the Gregorian
 *     calendar; we additionally accept years below 1582 because Postgres
 *     date columns happily store them and our app never surfaces them).
 *   - Month MUST be 1..12.
 *   - Day MUST be 1..daysInMonth(year, month) — so calendar-invalid dates
 *     like 2099-02-30, 2100-02-29 (non-leap century), 2099-04-31 are
 *     rejected. This avoids `formatBookingDate` rendering a real-looking
 *     weekday for a date that does not exist.
 */
export function parseYmd(ymd: string): { year: number; month: number; day: number } | null {
  if (typeof ymd !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** 0 = Sunday … 6 = Saturday. Sakamoto's algorithm. */
export function dayOfWeek(year: number, month: number, day: number): number {
  const t = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
  let y = year;
  if (month < 3) y -= 1;
  return (
    (y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + t[month - 1] + day) % 7
  );
}

/** "YYYY-MM-DD" → "M월 D일 (요일)". Falls back to the raw input on parse error. */
export function formatBookingDate(ymd: string): string {
  const parts = parseYmd(ymd);
  if (!parts) return ymd;
  const { year, month, day } = parts;
  const dow = dayOfWeek(year, month, day);
  return `${month}월 ${day}일 (${WEEKDAYS[dow]})`;
}

/** Single-character Korean weekday for a "YYYY-MM-DD" string. */
export function weekdayLabel(ymd: string): string {
  const parts = parseYmd(ymd);
  if (!parts) return "";
  return WEEKDAYS[dayOfWeek(parts.year, parts.month, parts.day)];
}

export const WEEKDAY_LABELS = WEEKDAYS;
