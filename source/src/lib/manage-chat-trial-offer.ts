import { z } from "zod";
import { BOOKING_MAX_AMOUNT, BOOKING_PARTY_SIZES } from "./booking-price";
import { bookingClient } from "./booking-contracts";

export const CHAT_TRIAL_MAX_UNIT_PRICE = Math.floor(
  BOOKING_MAX_AMOUNT / Math.max(...BOOKING_PARTY_SIZES),
);
const unitPrice = z.number().int().min(1).max(CHAT_TRIAL_MAX_UNIT_PRICE);
const offer = z
  .object({
    price: unitPrice.nullable(),
    published: z.boolean(),
    revision: z.number().int().nonnegative(),
  })
  .refine((value) => !value.published || value.price !== null);
export type ManagedChatTrialOffer = z.infer<typeof offer>;

export async function manageChatTrialOffer(
  client: unknown,
  actor: string,
  counselorId: string,
  change?: { price: number; published: boolean; revision: number },
) {
  const args = change
    ? {
        _price: unitPrice.parse(change.price),
        _published: change.published,
        _revision: change.revision,
      }
    : {};
  const { data, error } = await bookingClient(client).rpc("manage_chat_trial_offer", {
    _actor: actor,
    _counselor_id: counselorId,
    ...args,
  });
  if (error)
    throw new Error("15분 시험 예약 설정을 확인하지 못했습니다. 최신 설정을 다시 불러와 주세요.");
  return offer.parse(data);
}
