import { z } from "zod";
const text = (max: number) => z.string().trim().min(1).max(max);
const requestId = z.string().uuid();
const page = z.number().int().min(1).max(10000).default(1);
const query = z.string().trim().max(100).default("");
export const supportStatus = z.enum(["open", "in_progress", "resolved", "closed"]);
export const supportKind = z.enum(["faq", "notice", "policy"]);
export const publicPolicyCategory = z.enum(["terms", "privacy", "marketing"]);
export const supportEmptySchema = z.object({}).strict();
export const supportScreeningPageSchema = z.object({ page }).strict();
export const supportTicketListSchema = z
  .object({ status: z.union([supportStatus, z.literal("all")]).default("all"), query, page })
  .strict();
export const supportTicketGetSchema = z.object({ ticketId: requestId, page }).strict();
export const supportTicketCreateSchema = z
  .object({
    topic: z.enum(["booking", "account", "error", "onboarding", "other"]),
    subject: text(160),
    body: text(5000),
    requestId,
  })
  .strict();
export const supportMessageSchema = z
  .object({ ticketId: requestId, body: text(5000), requestId })
  .strict();
export const supportTicketStatusSchema = z
  .object({
    ticketId: requestId,
    status: supportStatus,
    expectedRevision: z.number().int().positive(),
    requestId,
  })
  .strict();
export const supportPurpose = z.enum(["general", "booking", "onboarding"]);
export const supportAudience = z.enum(["public", "counselor"]);
export const supportDocumentListSchema = z
  .object({
    kind: supportKind,
    query,
    page,
    purpose: z.union([supportPurpose, z.literal("all")]).optional(),
  })
  .strict();
export const supportAdminDocumentListSchema = supportDocumentListSchema
  .extend({
    audience: z.union([supportAudience, z.literal("all")]).optional(),
  })
  .strict();
export const supportDocumentGetSchema = z.object({ documentId: requestId }).strict();
export const supportDocumentSaveSchema = z
  .object({
    documentId: requestId.nullable(),
    kind: supportKind,
    category: text(60),
    title: text(160),
    body: text(20000),
    version: text(50),
    expectedRevision: z.number().int().min(0),
    purpose: supportPurpose.optional(),
    action: z.enum(["none", "booking", "inquiry", "onboarding"]).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    requestId,
  })
  .strict()
  .refine(
    (value) =>
      value.kind !== "policy" ||
      [
        "terms",
        "privacy",
        "marketing",
        "reviews",
        "third_party",
        "other",
        "onboarding_message",
        "onboarding_recording",
      ].includes(value.category),
    "정책 종류를 선택해 주세요.",
  );
export const supportDocumentPublishSchema = z
  .object({
    documentId: requestId,
    expectedRevision: z.number().int().positive(),
    expectedPublicationRevision: z.number().int().min(0),
    publish: z.boolean(),
    policyConfirmed: z.boolean(),
    requestId,
  })
  .strict();
export const supportDocumentAudienceSchema = z
  .object({
    documentId: requestId,
    expectedRevision: z.number().int().positive(),
    expectedPublicationRevision: z.number().int().min(0),
    expectedAudience: supportAudience,
    audience: supportAudience,
    confirmed: z.literal(true),
    reason: text(500),
    requestId,
  })
  .strict();
export const supportSettingsSchema = z
  .object({
    hours: z.string().trim().max(2000).nullable(),
    timezone: text(100),
    introduction: z.string().trim().max(2000).nullable(),
    expectedRevision: z.number().int().min(0),
    requestId,
  })
  .strict();
export function supportValidate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new Error(
      "입력 내용을 확인해 주세요. 필수 항목과 글자 수를 확인한 뒤 다시 시도해 주세요.",
    );
  return result.data;
}
