import { z } from "zod";

export const BOOKING_PARTY_SIZES = Object.freeze([1, 2, 3, 4, 5, 6] as const);
export const BOOKING_DURATION_MIN = 30;
export const bookingPartySizeSchema = z.number().int().min(1).max(6);
export const BOOKING_MAX_AMOUNT = 2_147_483_647;

/** Display estimate only. The existing PostgreSQL trigger remains authoritative.
 * Public counselor publication requires a positive price; missing/invalid/zero
 * prices must not turn a failed lookup into a free reservation. */
export function estimateBookingPrice(
  base: unknown,
  party: unknown,
  duration: unknown = BOOKING_DURATION_MIN,
): number | null {
  if (
    typeof base !== "number" ||
    !Number.isSafeInteger(base) ||
    base <= 0 ||
    base > BOOKING_MAX_AMOUNT ||
    !bookingPartySizeSchema.safeParse(party).success ||
    typeof duration !== "number" ||
    !Number.isSafeInteger(duration) ||
    duration < 30 ||
    duration > 240 ||
    duration % 30 !== 0
  )
    return null;
  const amount = base * (duration / 30) * (party as number);
  return Number.isSafeInteger(amount) && amount > 0 && amount <= BOOKING_MAX_AMOUNT ? amount : null;
}
