import { z } from "zod";
const requestId = z.string().uuid();
const note = z.string().trim().min(1).max(2000);
const expectedRevision = z.number().int().min(1);
export const preferenceSchema = z
  .object({
    bookingEmail: z.boolean(),
    expectedActor: z.string().uuid(),
    readingEmail: z.boolean(),
    marketingEmail: z.boolean(),
    expectedRevision: z.number().int().min(0),
    requestId,
  })
  .strict();
export const withdrawalCreateSchema = z
  .object({ reason: note, confirmed: z.literal(true), requestId })
  .strict();
export const withdrawalGetSchema = z.object({ withdrawalId: z.string().uuid() }).strict();
export const withdrawalListSchema = z
  .object({
    status: z
      .enum([
        "all",
        "requested",
        "reviewing",
        "needs_information",
        "policy_hold",
        "rejected",
        "withdrawn",
      ])
      .default("all"),
    page: z.number().int().min(1).max(100000).default(1),
  })
  .strict();
export const withdrawalUpdateSchema = z
  .object({
    withdrawalId: z.string().uuid(),
    action: z.enum(["supplement", "withdraw"]),
    note,
    expectedRevision,
    requestId,
  })
  .strict();
export const withdrawalReviewSchema = z
  .object({
    withdrawalId: z.string().uuid(),
    status: z.enum(["reviewing", "needs_information", "policy_hold", "rejected"]),
    note,
    expectedRevision,
    requestId,
  })
  .strict();
export function memberValidate<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new Error("입력 내용과 확인 항목을 확인해 주세요.");
  return result.data;
}
