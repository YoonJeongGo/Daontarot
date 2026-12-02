import { z } from "zod";
import { benefitNotice, benefitPolicySchema } from "./benefits";
const id = z.string().uuid(),
  revision = z.number().int().positive(),
  reason = z.string().trim().min(1).max(240);
export const couponListSchema = z.object({ counselorId: id.nullable() }).strict();
export const couponOfferSchema = z
  .object({
    counselorId: id,
    policy: benefitPolicySchema,
    discountAmount: z.number().int().positive().max(100000000),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    reason,
    requestId: id,
  })
  .strict()
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), "종료 시각을 확인해 주세요.");
export const couponPublishSchema = z
  .object({ policyId: id, publish: z.boolean(), expectedRevision: revision, reason, requestId: id })
  .strict();
export const quoteCreateSchema = z
  .object({
    couponId: id,
    counselorId: id,
    productCode: z.literal("booking_30"),
    quantity: z.literal(1),
    requestId: id,
  })
  .strict();
export const quoteActionSchema = z
  .object({ id, action: z.enum(["accept", "cancel"]), expectedRevision: revision, requestId: id })
  .strict();
export type CouponOffer = {
  policyId: string;
  counselorId: string;
  counselorName: string;
  title: string;
  productCode: "booking_30";
  referencePrice: number;
  discountAmount: number;
  trialPrice: number;
  couponCost: number;
  totalStock: number;
  stockRemaining: number;
  perUserLimit: number;
  validDays: number;
  startsAt: string;
  endsAt: string;
  published: boolean;
  revision: number;
  testMode: true;
  available: boolean;
};
export type CouponOfferPage = { items: CouponOffer[]; serverNow: string };
export type CouponAdmin = {
  history: {
    policyId: string;
    action: "created" | "published" | "unpublished";
    revision: number;
    reason: string;
    createdAt: string;
  }[];
  available: boolean;
  testMode: true;
  items: CouponOffer[];
  counselors: { id: string; name: string; price: number }[];
};
export type CouponQuote = {
  id: string;
  couponId: string;
  counselorId: string;
  policyId: string;
  productCode: "booking_30";
  quantity: 1;
  baseAmount: number;
  discountAmount: number;
  finalAmount: number;
  status: "quoted" | "accepted" | "cancelled" | "expired";
  revision: number;
  expiresAt: string;
  createdAt: string;
  testMode: true;
};
export type QuoteDashboard = { testMode: true; offers: CouponOffer[]; quotes: CouponQuote[] };
export const quoteLabels = {
  quoted: "견적 확인",
  accepted: "시험 적용됨",
  cancelled: "취소됨",
  expired: "기간 만료",
};
export function couponNotice(message: string) {
  const values: Record<string, string> = {
    COUPON_INVALID: "입력 내용과 기간을 확인해 주세요.",
    COUPON_TARGET_UNAVAILABLE: "상담사나 쿠폰 조건이 변경되었습니다.",
    COUPON_NOT_FOUND: "쿠폰 또는 견적을 찾을 수 없습니다.",
    COUPON_CONFLICT: "다른 변경이 먼저 처리되었습니다. 새로 불러와 주세요.",
    COUPON_UNUSABLE: "쿠폰 상태와 유효기간을 확인해 주세요.",
    COUPON_QUOTE_REQUIRED: "시험 견적에서 적용하거나 취소해 주세요.",
  };
  return (
    Object.entries(values).find(([code]) => message.includes(code))?.[1] ?? benefitNotice(message)
  );
}
export function couponValidate<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw Error("입력 내용과 기간을 확인해 주세요.");
  return result.data;
}
