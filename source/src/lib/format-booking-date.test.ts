import { describe, it, expect } from "vitest";
import { parseYmd, dayOfWeek, formatBookingDate, weekdayLabel } from "./format-booking-date";

describe("parseYmd", () => {
  it("parses valid YYYY-MM-DD", () => {
    expect(parseYmd("2099-06-15")).toEqual({ year: 2099, month: 6, day: 15 });
    expect(parseYmd("2026-01-01")).toEqual({ year: 2026, month: 1, day: 1 });
    expect(parseYmd("1999-12-31")).toEqual({ year: 1999, month: 12, day: 31 });
  });
  it("strips leading zeros from month and day", () => {
    expect(parseYmd("2026-01-09")).toEqual({ year: 2026, month: 1, day: 9 });
    expect(parseYmd("2026-06-01")).toEqual({ year: 2026, month: 6, day: 1 });
    expect(parseYmd("0001-01-01")).toEqual({ year: 1, month: 1, day: 1 });
    expect(parseYmd("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 });
  });
  it("handles leap-year boundary days in February", () => {
    expect(parseYmd("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseYmd("2000-02-29")).toEqual({ year: 2000, month: 2, day: 29 });
    // 2100 is divisible by 100 but NOT by 400 → not a leap year.
    expect(parseYmd("2100-02-29")).toBeNull();
    // 2099 is not a leap year either.
    expect(parseYmd("2099-02-29")).toBeNull();
    // Feb 28 is always valid.
    expect(parseYmd("2099-02-28")).toEqual({ year: 2099, month: 2, day: 28 });
  });
  it("rejects out-of-range month and day values", () => {
    expect(parseYmd("2099-00-15")).toBeNull();
    expect(parseYmd("2099-13-01")).toBeNull();
    expect(parseYmd("2099-06-00")).toBeNull();
    expect(parseYmd("2099-06-32")).toBeNull();
    expect(parseYmd("2099-01-99")).toBeNull();
  });
  it("rejects calendar-impossible day-per-month combinations", () => {
    // 30-day months → 31 is invalid
    expect(parseYmd("2099-04-31")).toBeNull();
    expect(parseYmd("2099-06-31")).toBeNull();
    expect(parseYmd("2099-09-31")).toBeNull();
    expect(parseYmd("2099-11-31")).toBeNull();
    // February in a common year
    expect(parseYmd("2099-02-30")).toBeNull();
    expect(parseYmd("2099-02-31")).toBeNull();
    // 31-day months still accept 31
    expect(parseYmd("2099-01-31")).toEqual({ year: 2099, month: 1, day: 31 });
    expect(parseYmd("2099-12-31")).toEqual({ year: 2099, month: 12, day: 31 });
  });
  it("rejects year 0 and negative-shaped years", () => {
    expect(parseYmd("0000-01-01")).toBeNull();
    // Regex already rejects "-001-01-01" etc.
    expect(parseYmd("-001-01-01")).toBeNull();
  });
  it("rejects invalid input", () => {
    expect(parseYmd("")).toBeNull();
    expect(parseYmd("2099/06/15")).toBeNull();
    expect(parseYmd("06-15-2099")).toBeNull();
    expect(parseYmd("20990615")).toBeNull();
    expect(parseYmd("2099-6-15")).toBeNull();
    expect(parseYmd("2099-06-5")).toBeNull();
    // @ts-expect-error runtime guard
    expect(parseYmd(undefined)).toBeNull();
    // @ts-expect-error runtime guard
    expect(parseYmd(20990615)).toBeNull();
    // @ts-expect-error runtime guard
    expect(parseYmd(null)).toBeNull();
  });
});

describe("dayOfWeek (Sakamoto)", () => {
  // Reference: known calendar dates
  it.each([
    ["2026-05-19", 2], // Tue
    ["2099-06-15", 1], // Mon
    ["2099-03-15", 0], // Sun
    ["2000-02-29", 2], // Tue (leap)
    ["2024-02-29", 4], // Thu (leap)
    ["2100-03-01", 1], // Mon (NOT a leap year)
    ["1900-01-01", 1], // Mon
    ["2000-01-01", 6], // Sat
    ["2024-12-31", 2], // Tue
  ])("%s → %i", (ymd, expected) => {
    const { year, month, day } = parseYmd(ymd)!;
    expect(dayOfWeek(year, month, day)).toBe(expected);
  });
});

describe("formatBookingDate", () => {
  it("formats with single-char Korean weekday", () => {
    expect(formatBookingDate("2099-06-15")).toBe("6월 15일 (월)");
    expect(formatBookingDate("2099-03-15")).toBe("3월 15일 (일)");
    expect(formatBookingDate("2026-01-01")).toBe("1월 1일 (목)");
    expect(formatBookingDate("2024-02-29")).toBe("2월 29일 (목)");
  });
  it("strips leading zeros from month/day", () => {
    expect(formatBookingDate("2026-01-09")).toMatch(/^1월 9일 /);
  });
  it("falls back to raw string on bad input", () => {
    expect(formatBookingDate("not-a-date")).toBe("not-a-date");
    expect(formatBookingDate("2099-13-01")).toBe("2099-13-01");
    // Calendar-invalid dates also fall back rather than rendering a
    // misleading weekday for a non-existent date.
    expect(formatBookingDate("2099-02-30")).toBe("2099-02-30");
    expect(formatBookingDate("2100-02-29")).toBe("2100-02-29");
    expect(formatBookingDate("2099-04-31")).toBe("2099-04-31");
  });
  it("is timezone-independent", () => {
    const original = Date.prototype.getTimezoneOffset;
    try {
      for (const off of [0, -540, 300, -720, 600]) {
        Date.prototype.getTimezoneOffset = function () {
          return off;
        };
        expect(formatBookingDate("2099-06-15")).toBe("6월 15일 (월)");
      }
    } finally {
      Date.prototype.getTimezoneOffset = original;
    }
  });
});

describe("weekdayLabel", () => {
  it("returns single-char weekday", () => {
    expect(weekdayLabel("2099-06-15")).toBe("월");
    expect(weekdayLabel("2099-03-15")).toBe("일");
  });
  it("handles dates with leading zeros", () => {
    expect(weekdayLabel("2026-01-01")).toBe("목");
    expect(weekdayLabel("2026-01-09")).toBe("금");
    expect(weekdayLabel("2026-06-01")).toBe("월");
  });
  it("handles leap-year boundary days in February", () => {
    expect(weekdayLabel("2024-02-29")).toBe("목"); // 2024 leap year
    expect(weekdayLabel("2000-02-29")).toBe("화"); // 2000 leap year
    expect(weekdayLabel("2100-03-01")).toBe("월"); // 2100 NOT leap year, Mar 1
  });
  it("returns empty string on out-of-range or invalid input", () => {
    expect(weekdayLabel("2099-00-15")).toBe("");
    expect(weekdayLabel("2099-13-01")).toBe("");
    expect(weekdayLabel("2099-06-00")).toBe("");
    expect(weekdayLabel("2099-06-32")).toBe("");
    // Calendar-impossible dates also return "".
    expect(weekdayLabel("2099-02-30")).toBe("");
    expect(weekdayLabel("2100-02-29")).toBe("");
    expect(weekdayLabel("2099-04-31")).toBe("");
    expect(weekdayLabel("bad")).toBe("");
    expect(weekdayLabel("")).toBe("");
    // @ts-expect-error runtime guard
    expect(weekdayLabel(undefined)).toBe("");
    // @ts-expect-error runtime guard
    expect(weekdayLabel(null)).toBe("");
  });
});
