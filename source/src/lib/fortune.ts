import { z } from "zod";
export const fortuneKinds = ["daily", "compatibility"] as const;
export type FortuneKind = (typeof fortuneKinds)[number];
export function seoulToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
export const solarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(value + "T00:00:00Z");
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value &&
      value >= "0001-01-01" &&
      value <= seoulToday()
    );
  }, "올바른 양력 생년월일을 입력해주세요.");
export const fortunePersonSchema = z
  .object({
    birthDate: solarDateSchema,
    birthTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable(),
    sex: z.enum(["unspecified", "female", "male"]),
  })
  .strict();
export const fortuneInputSchema = z
  .object({
    label: z.string().trim().max(40),
    calendar: z.literal("solar"),
    people: z.array(fortunePersonSchema).min(1).max(2),
    relationship: z.enum(["romantic", "friend", "family", "work", "other"]).nullable(),
    consent: z.literal(true),
  })
  .strict();
export const fortuneSaveSchema = z
  .object({
    id: z.string().uuid().nullable(),
    kind: z.enum(fortuneKinds),
    input: fortuneInputSchema,
    revision: z.number().int().min(0),
    requestId: z.string().uuid(),
    expectedActorId: z.string().uuid().optional(),
  })
  .strict()
  .refine((v) =>
    v.kind === "daily"
      ? v.input.people.length === 1 && v.input.relationship === null
      : v.input.people.length === 2 && v.input.relationship !== null,
  );
export const fortuneGetSchema = z.object({ id: z.string().uuid() }).strict();
export const fortuneDeleteSchema = fortuneGetSchema
  .extend({
    revision: z.number().int().min(1),
    requestId: z.string().uuid(),
    expectedActorId: z.string().uuid().optional(),
  })
  .strict();
export type FortunePerson = z.infer<typeof fortunePersonSchema>;
export type FortuneInput = z.infer<typeof fortuneInputSchema>;
export type FortuneRecord = {
  id: string;
  kind: FortuneKind;
  input: FortuneInput;
  revision: number;
  createdAt: string;
  updatedAt: string;
  resultStatus: "calculation_unavailable";
  result: null;
};
export type FortuneSummary = Omit<FortuneRecord, "input" | "result"> & { label: string };
const fortuneRejections: Record<string, string> = {
  FORTUNE_AUTH_REQUIRED: "로그인이 필요해요.",
  FORTUNE_NOT_FOUND: "이 기록을 열 수 없어요.",
  FORTUNE_DELETED: "삭제한 기록이에요. 새 기록으로 입력해주세요.",
  FORTUNE_CONFLICT: "다른 변경이 먼저 저장됐어요. 기록을 다시 열어주세요.",
  FORTUNE_REQUEST_CONFLICT: "저장 요청이 달라졌어요. 입력을 확인해주세요.",
  FORTUNE_INVALID: "날짜와 입력 항목을 확인해주세요.",
  FORTUNE_LIMIT: "기록은 최대 100개까지 보관할 수 있어요.",
  FORTUNE_ACCOUNT_CHANGED: "계정이 변경됐어요.",
};
export function fortuneNotice(message: string) {
  return (
    fortuneRejections[message.match(/FORTUNE_[A-Z_]+/)?.[0] ?? ""] ??
    "기록의 처리 결과를 확인하지 못했어요."
  );
}
export function isFortuneRejection(cause: unknown) {
  return cause instanceof Error && Object.values(fortuneRejections).includes(cause.message);
}
