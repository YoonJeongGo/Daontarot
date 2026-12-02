import { bookingClient, dataRows } from "./booking-contracts";
export function kstParts(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const dateKey = kst.toISOString().slice(0, 10);
  return {
    dateKey,
    minutes: kst.getUTCHours() * 60 + kst.getUTCMinutes(),
    time: kst.toISOString().slice(11, 16),
  };
}
export function kstCalendarDay(now = new Date()) {
  return new Date(`${kstParts(now).dateKey}T12:00:00`);
}
export function isValidDateKey(date: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date
  );
}
export function normalizeTime(time: string) {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(time);
  return match && Number(match[1]) < 24 && Number(match[2]) < 60
    ? `${match[1].padStart(2, "0")}:${match[2]}`
    : "";
}
// The UI's full-day fallback must also query booked starts for the full day.
export function bookingTimeFilter(timeFrom: string, timeTo: string) {
  const from = normalizeTime(timeFrom) || null;
  const to = normalizeTime(timeTo) || null;
  const invalid = from !== null && to !== null && from > to;
  return { invalid, from: invalid ? null : from, to: invalid ? null : to };
}
export function generateSlots(start: string, end: string, step: number, duration = 30) {
  const from = normalizeTime(start),
    to = normalizeTime(end);
  if (
    !from ||
    !to ||
    !Number.isInteger(step) ||
    step < 5 ||
    step > 240 ||
    !Number.isInteger(duration) ||
    duration < 30 ||
    duration > 240
  )
    return [];
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const slots: string[] = [];
  for (let m = minutes(from); m + duration <= minutes(to); m += step)
    slots.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  return slots;
}
export function isPastBookingSlot(date: string, time: string, now = new Date()) {
  const kst = kstParts(now);
  return date < kst.dateKey || (date === kst.dateKey && normalizeTime(time) <= kst.time);
}

export type DateAvailabilityRule = {
  kind: "closed" | "override" | "blocked";
  start_time: string | null;
  end_time: string | null;
  slot_duration_min: number;
};
export type WeeklyAvailability = {
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_duration_min: number;
  is_active?: boolean;
};
/** Open intervals for the human-readable hours summary (not slot generation). */
export function dateBusinessWindows(
  weekly: WeeklyAvailability[],
  rules: DateAvailabilityRule[],
  dayOfWeek: number,
): WeeklyAvailability[] {
  if (rules.some((rule) => rule.kind === "closed")) return [];
  const overrides = rules.filter((rule) => rule.kind === "override");
  const windows = (
    overrides.length
      ? overrides
      : weekly.filter((row) => row.day_of_week === dayOfWeek && row.is_active !== false)
  ).map((row) => ({
    day_of_week: dayOfWeek,
    start_time: normalizeTime(row.start_time ?? ""),
    end_time: normalizeTime(row.end_time ?? ""),
    slot_duration_min: row.slot_duration_min,
  }));
  return rules
    .filter((rule) => rule.kind === "blocked")
    .reduce((current, rule) => {
      const start = normalizeTime(rule.start_time ?? ""),
        end = normalizeTime(rule.end_time ?? "");
      return current.flatMap((row) => {
        if (!start || !end || start >= row.end_time || end <= row.start_time) return [row];
        return [
          ...(row.start_time < start ? [{ ...row, end_time: start }] : []),
          ...(end < row.end_time ? [{ ...row, start_time: end }] : []),
        ];
      });
    }, windows);
}
/** UI preview only; the database rechecks the same rules on every booking write. */
export function applyDateAvailability(
  weekly: WeeklyAvailability[],
  rules: DateAvailabilityRule[],
  dayOfWeek: number,
  duration = 30,
): string[] {
  if (rules.some((rule) => rule.kind === "closed")) return [];
  const overrides = rules.filter((rule) => rule.kind === "override");
  const windows = overrides.length
    ? overrides
    : weekly.filter((row) => row.day_of_week === dayOfWeek && row.is_active !== false);
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const blocked = rules.filter((rule) => rule.kind === "blocked");
  return [
    ...new Set(
      windows.flatMap((row) =>
        generateSlots(row.start_time ?? "", row.end_time ?? "", row.slot_duration_min, duration),
      ),
    ),
  ]
    .filter(
      (time) =>
        !blocked.some((rule) => {
          const start = normalizeTime(rule.start_time ?? ""),
            end = normalizeTime(rule.end_time ?? "");
          return (
            start &&
            end &&
            minutes(time) < minutes(end) &&
            minutes(time) + duration > minutes(start)
          );
        }),
    )
    .sort();
}

export async function loadAvailableSlots(
  rawClient: unknown,
  tarotistId: string,
  date: string,
  now = new Date(),
  duration = 30,
) {
  const client = bookingClient(rawClient);
  if (!isValidDateKey(date)) throw new Error("Invalid booking date");
  if (!Number.isInteger(duration) || duration < 30 || duration > 240 || duration % 30 !== 0)
    throw new Error("Invalid booking duration");
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const base = {
    tarotist_id: tarotistId,
    date,
    timezone: "Asia/Seoul",
    day_of_week: dow,
    now_kst: kstParts(now),
  };
  const { data, error } = await client.rpc("get_available_booking_slots", {
    _tarotist_id: tarotistId,
    _booking_date: date,
    _duration_min: duration,
  });
  if (error || !Array.isArray(data)) throw new Error("Failed to load available slots");
  if (dataRows(data).length !== data.length) throw new Error("Invalid available-slot response");
  return {
    ...base,
    slots: dataRows(data).map((row) => {
      const time = normalizeTime(String(row.time));
      if (
        !time ||
        typeof row.available !== "boolean" ||
        typeof row.past !== "boolean" ||
        typeof row.booked !== "boolean"
      )
        throw new Error("Invalid available-slot response");
      return { time, available: row.available, past: row.past, booked: row.booked };
    }),
  };
}
