import { z } from "zod";
import { BOOKING_PARTY_SIZES, bookingPartySizeSchema, estimateBookingPrice } from "./booking-price";
import { bookingClient } from "./booking-contracts";

const sizes = z
  .array(bookingPartySizeSchema)
  .min(1)
  .max(6)
  .refine((values) => new Set(values).size === values.length);
const publicOption = z.object({ id: z.string().uuid(), partySizes: sizes });
const managedOption = z.object({
  revision: z.number().int().nonnegative(),
  partySizes: sizes,
  published: z.boolean(),
});
export type ManagedBookingOption = z.infer<typeof managedOption>;

/** Null is the database projection for an existing profile without custom settings. */
export function readBookingOffer(raw: unknown): { id?: string; partySizes: readonly number[] } {
  if (raw == null) return { partySizes: BOOKING_PARTY_SIZES };
  const option = publicOption.safeParse(raw);
  return option.success ? option.data : { partySizes: [] };
}

export async function loadBookingOption(client: unknown, counselorId: string) {
  const { data, error } = await bookingClient(client).rpc("get_counselor_booking_option", {
    _counselor_id: counselorId,
  });
  if (error) throw new Error("예약 옵션을 불러오지 못했습니다.");
  return managedOption.parse(data);
}

export function bookingOfferLabel(base: number, raw: unknown) {
  const { partySizes } = readBookingOffer(raw);
  if (!partySizes.length) return "예약 접수 중지";
  const people = Math.min(...partySizes);
  const price = estimateBookingPrice(base, people);
  return price === null
    ? "금액 확인 필요"
    : `${price.toLocaleString("ko-KR")}원 / 30분 · ${people}명`;
}

export async function saveBookingOption(
  client: unknown,
  counselorId: string,
  option: ManagedBookingOption,
) {
  const value = managedOption.parse(option);
  const { data, error } = await bookingClient(client).rpc("save_counselor_booking_option", {
    _counselor_id: counselorId,
    _expected_revision: value.revision,
    _party_sizes: value.partySizes,
    _published: value.published,
  });
  if (error) throw new Error("예약 옵션의 현재 설정을 확인해 주세요.");
  return managedOption.parse(data);
}
