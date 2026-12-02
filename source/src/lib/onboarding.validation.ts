import { z } from "zod";
const requestId = z.string().uuid();
const applicationId = z.string().uuid();
const expectedActorId = z.string().uuid().optional();
const expectedRevision = z.number().int().min(1);
const note = z.string().trim().min(1).max(2000);
export const onboardingConsentReadSchema = z
  .object({ applicationId, expectedActorId: z.string().uuid() })
  .strict();
export const onboardingConsentChoiceSchema = onboardingConsentReadSchema
  .extend({
    purpose: z.enum(["onboarding_message", "onboarding_recording"]),
    documentId: z.string().uuid(),
    revision: z.number().int().positive(),
    decision: z.enum(["agreed", "declined", "withdrawn"]),
    previousId: z.string().uuid().nullable(),
    requestId,
  })
  .strict();
export const onboardingAddressLimit = 200;
export const onboardingAddressFields = ["address", "addressDetail"] as const;
export const onboardingAddressSchema = z
  .string()
  .refine((value) => !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value))
  .transform((value) => value.replace(/^\p{Zs}+|\p{Zs}+$/gu, ""))
  .refine((value) => Array.from(value).length <= onboardingAddressLimit)
  .transform((value) => value || null)
  .nullable()
  .optional();
export const onboardingDraftSchema = z
  .object({
    publicName: z.string().trim().max(80),
    publicTitle: z.string().trim().max(120),
    publicIntroduction: z.string().trim().max(6000),
    contactName: z.string().trim().max(80),
    contactEmail: z
      .string()
      .trim()
      .max(254)
      .refine((value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)),
    contactPhone: z
      .string()
      .trim()
      .max(30)
      .refine((value) => !value || /^\+?[0-9 ()-]{7,30}$/.test(value)),
    experience: z.string().trim().max(4000),
    address: onboardingAddressSchema,
    addressDetail: onboardingAddressSchema,
    hasConsultationOffice: z.boolean().nullable().optional(),
    field: z.literal("tarot"),
    method: z.literal("booking"),
  })
  .strict();
export const onboardingSaveSchema = z
  .object({
    draft: onboardingDraftSchema,
    expectedRevision: z.number().int().min(0),
    expectedActorId,
    requestId,
  })
  .strict();
export const onboardingGetSchema = z
  .object({ applicationId: applicationId.optional(), expectedActorId })
  .strict();
export const onboardingSubmitSchema = z
  .object({
    applicationId,
    expectedRevision,
    expectedActorId,
    confirmed: z.literal(true),
    requestId,
  })
  .strict();
export const onboardingWithdrawSchema = z
  .object({ applicationId, expectedRevision, expectedActorId, requestId })
  .strict();
export const onboardingReviewSchema = z
  .object({
    expectedActorId,
    applicationId,
    expectedRevision,
    status: z.enum(["under_review", "needs_information", "rejected"]),
    note,
    requestId,
  })
  .strict();
export const onboardingApproveSchema = z
  .object({
    expectedActorId,
    applicationId,
    expectedRevision,
    price30min: z.number().int().min(1).max(100000000),
    confirmedProfile: z.literal(true),
    note,
    requestId,
  })
  .strict();
export const onboardingListSchema = z
  .object({
    status: z
      .enum([
        "all",
        "draft",
        "submitted",
        "under_review",
        "needs_information",
        "approved",
        "rejected",
        "withdrawn",
      ])
      .default("all"),
    query: z.string().trim().max(80).default(""),
    page: z.number().int().min(1).max(100000).default(1),
  })
  .strict();
export function onboardingValidate<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new Error("입력 형식과 확인 항목을 확인해 주세요.");
  return result.data;
}
