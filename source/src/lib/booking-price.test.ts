import { describe, expect, it } from "vitest";
import {
  BOOKING_DURATION_MIN,
  BOOKING_MAX_AMOUNT,
  BOOKING_PARTY_SIZES,
  bookingPartySizeSchema,
  estimateBookingPrice,
} from "./booking-price";

describe("existing booking price display contract", () => {
  it("reuses the six-person range and fixed thirty-minute UI duration", () => {
    expect(BOOKING_PARTY_SIZES).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Object.isFrozen(BOOKING_PARTY_SIZES)).toBe(true);
    expect(BOOKING_DURATION_MIN).toBe(30);
    for (const party of BOOKING_PARTY_SIZES)
      expect(estimateBookingPrice(30000, party)).toBe(30000 * party);
    expect(estimateBookingPrice(41000, 3)).toBe(123000);
    expect(estimateBookingPrice(30000, 2, 60)).toBe(120000);
    expect(estimateBookingPrice(30000, 6, 240)).toBe(1440000);
  });
  it.each([0, -1, 1.5, 7, NaN, Infinity, "2", [2], null, undefined])(
    "refuses invalid or coerced participants: %j",
    (party) => {
      expect(bookingPartySizeSchema.safeParse(party).success).toBe(false);
      expect(estimateBookingPrice(30000, party)).toBeNull();
    },
  );
  it.each([0, -1, 1.1, NaN, Infinity, "30000", null, undefined, {}, Number.MAX_SAFE_INTEGER])(
    "does not turn invalid or unavailable price into free booking: %j",
    (base) => {
      expect(estimateBookingPrice(base, 1)).toBeNull();
    },
  );
  it("rejects invalid lengths and integer overflow without altering the database pricing rules", () => {
    for (const duration of [0, 29, 31, 45, 241, 270, "30", null])
      expect(estimateBookingPrice(30000, 2, duration)).toBeNull();
    expect(estimateBookingPrice(BOOKING_MAX_AMOUNT, 1)).toBe(BOOKING_MAX_AMOUNT);
    expect(estimateBookingPrice(BOOKING_MAX_AMOUNT, 2)).toBeNull();
  });
});
