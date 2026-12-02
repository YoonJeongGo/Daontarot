import { z } from "zod";
import { catalogQuerySchema } from "./catalog-input";
import type { CounselorPage } from "./catalog.types";
import { withCatalogVacation } from "./catalog-vacation";

export const consultedCatalogReadError =
  "상담한 선생님 목록을 확인하지 못했습니다. 다시 시도해 주세요.";
export type ConsultedCounselorPage = CounselorPage & { actorId: string };
const uuid = z.string().uuid(),
  money = z.number().int().nonnegative(),
  count = z.number().int().nonnegative();
const coupon = z.object({
  policyId: uuid,
  counselorId: uuid,
  counselorName: z.string(),
  title: z.string(),
  productCode: z.literal("booking_30"),
  referencePrice: money,
  discountAmount: money,
  trialPrice: money,
  couponCost: count,
  totalStock: count,
  stockRemaining: count,
  perUserLimit: count,
  validDays: count,
  startsAt: z.string(),
  endsAt: z.string(),
  published: z.boolean(),
  revision: count,
  testMode: z.literal(true),
  available: z.boolean(),
});
const trial = z.object({
  id: uuid,
  counselorId: uuid,
  counselorName: z.string(),
  title: z.string(),
  photoUrl: z.string().nullable(),
  fields: z.array(z.string()),
  reviewCount: count,
  productCode: z.literal("booking_30"),
  method: z.literal("booking"),
  durationMin: z.literal(30),
  startsAt: z.string(),
  endsAt: z.string(),
  referencePrice: money.nullable(),
  trialPrice: money,
  discountPercent: z.number().nullable(),
  remaining: count,
  phase: z.enum(["scheduled", "available", "sold_out", "ended"]),
  testMode: z.literal(true),
  serverTime: z.string(),
});
// Return only the existing public card fields. No booking identities or counts
// explaining the personal selection are sent to the browser.
const card = z.object({
  id: uuid,
  name: z.string(),
  title: z.string(),
  specialty: z.string(),
  photoUrl: z.string().nullable(),
  price30min: money,
  region: z.string(),
  fields: z.array(z.literal("tarot")),
  methods: z.array(z.literal("booking")),
  concernTags: z.array(z.string()),
  styleTags: z.array(z.string()),
  presence: z.enum(["online", "away", "offline"]),
  todayAvailable: z.boolean(),
  noteSupport: z.boolean().optional(),
  reviewCount: count,
  averageRating: z.number().nullable(),
  createdAt: z.string(),
  trialFlash: trial.nullable().optional(),
  coupon: coupon.nullable().optional(),
  vacation: z.unknown(),
});
const resultSchema = z
  .object({
    actorId: uuid,
    items: z.array(card).max(24),
    total: count,
    page: z.number().int().min(1).max(1000),
    size: z.number().int().min(1).max(24),
    regions: z.array(z.string()),
    noteFilterAvailable: z.boolean().optional(),
    concerns: z.array(z.string()),
  })
  .strict();
export function parseConsultedCatalogResult(
  value: unknown,
  actorId: string,
  query: z.infer<typeof catalogQuerySchema>,
): ConsultedCounselorPage {
  const result = resultSchema.safeParse(value);
  if (
    !result.success ||
    result.data.actorId !== actorId ||
    result.data.page !== query.page ||
    result.data.size !== query.size ||
    result.data.items.length > query.size ||
    result.data.items.length > result.data.total ||
    new Set(result.data.items.map((item) => item.id)).size !== result.data.items.length
  )
    throw Error(consultedCatalogReadError);
  try {
    return { ...result.data, items: result.data.items.map(withCatalogVacation) };
  } catch {
    throw Error(consultedCatalogReadError);
  }
}
