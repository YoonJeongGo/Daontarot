import { z } from "zod";
export const questionListSchema = z
  .object({
    query: z.string().trim().max(80).default(""),
    kind: z.enum(["all", "choice", "text"]).default("all"),
    access: z.enum(["all", "public"]).default("all"),
    scope: z.enum(["all", "mine", "inbox"]).default("all"),
    sort: z.enum(["recent", "popular", "participation"]).default("recent"),
    page: z.number().int().min(1).max(10000).default(1),
  })
  .strict();
export type QuestionFilters = z.infer<typeof questionListSchema>;
export const questionIdSchema = z.object({ questionId: z.string().uuid() }).strict();
export const questionSaveSchema = z
  .object({
    questionId: z.string().uuid().nullable(),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(5000),
    kind: z.enum(["choice", "text"]),
    options: z.array(z.string().trim().min(1).max(80)).max(6),
    visibility: z.enum(["public", "private"]),
    recipientId: z.string().uuid().nullable(),
    anonymous: z.boolean(),
    publish: z.boolean(),
    revision: z.number().int().min(0),
    requestId: z.string().uuid(),
  })
  .strict()
  .refine((v) =>
    v.kind === "text"
      ? v.options.length === 0
      : v.options.length >= 2 &&
        new Set(v.options.map((o) => o.toLowerCase())).size === v.options.length,
  )
  .refine((v) => v.visibility === "public" || v.recipientId !== null);
export const questionAnswerSchema = z
  .object({
    questionId: z.string().uuid(),
    choice: z.number().int().min(0).max(5).nullable(),
    body: z.string().trim().max(3000),
    requestId: z.string().uuid(),
  })
  .strict()
  .refine((v) => v.choice !== null || v.body.length > 0);
export const questionStatusSchema = z
  .object({
    questionId: z.string().uuid(),
    action: z.enum(["close", "delete"]),
    revision: z.number().int().min(1),
    requestId: z.string().uuid(),
  })
  .strict();
export const questionReactSchema = z
  .object({ questionId: z.string().uuid(), liked: z.boolean() })
  .strict();
export const questionReportSchema = z
  .object({
    questionId: z.string().uuid(),
    answerId: z.string().uuid().nullable(),
    reason: z.string().trim().min(5).max(500),
    requestId: z.string().uuid(),
  })
  .strict();
export const questionInspectSchema = z
  .object({ questionId: z.string().uuid(), reason: z.string().trim().min(5).max(500) })
  .strict();
export const questionModerateSchema = z
  .object({
    reportId: z.string().uuid(),
    hidden: z.boolean(),
    reason: z.string().trim().min(5).max(500),
    revision: z.number().int().min(1),
    requestId: z.string().uuid(),
  })
  .strict();
export const questionPageSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export type Question = {
  id: string;
  title: string;
  body: string;
  kind: "choice" | "text";
  options: string[];
  visibility: "public" | "private";
  recipientId: string | null;
  anonymous: boolean;
  authorLabel: string;
  status: "draft" | "open" | "closed";
  hidden: boolean;
  revision: number;
  createdAt: string;
  isOwner: boolean;
  answerCount: number;
  commentCount?: number;
  choices?: { index: number; label: string; count: number }[];
  reactionCount: number;
  liked: boolean;
  canEdit: boolean;
};
export type QuestionAnswer = {
  id: string;
  body: string;
  choice: number | null;
  counselorId: string;
  counselorName: string;
  specialty: string;
  createdAt: string;
  hidden: boolean;
};
export type QuestionDetail = {
  reportedItems?: { id: string; text: string }[];
  question: Question;
  answers: QuestionAnswer[];
  choices: { index: number; label: string; count: number }[];
  hasAnswered: boolean;
  canAnswer: boolean;
};
export type QuestionPage = { items: Question[]; total: number; page: number; size: number };
export type QuestionCounselor = { id: string; name: string; specialty: string };
export type QuestionReport = {
  id: string;
  questionId: string;
  answerId: string | null;
  reason: string;
  status: string;
  createdAt: string;
  revision: number;
  visibility: string;
  deleted: boolean;
  hidden: boolean;
};
export type QuestionReports = {
  items: QuestionReport[];
  total: number;
  page: number;
  size: number;
};
export function questionError(code: string) {
  if (/DISCUSSION_PRIVACY_LOCKED/.test(code))
    return "댓글이 있는 질문의 공개 범위와 상담사는 변경할 수 없어요.";
  if (/COMMENT_RATE_LIMIT/.test(code)) return "댓글 요청이 많아요. 잠시 후 다시 시도해 주세요.";
  if (/CONFLICT/.test(code)) return "질문이 변경됐어요. 새로 불러온 뒤 다시 확인해 주세요.";
  if (/ALREADY_ANSWERED/.test(code)) return "이미 답변한 질문입니다.";
  if (/ALREADY_REPORTED/.test(code)) return "이미 신고한 내용입니다.";
  if (/RATE_LIMIT/.test(code)) return "오늘 요청 한도에 도달했어요. 나중에 다시 시도해 주세요.";
  if (/COUNSELOR_REQUIRED/.test(code)) return "현재 활동 중인 상담사만 답변할 수 있어요.";
  if (/RECIPIENT/.test(code)) return "질문을 받을 상담사를 다시 선택해 주세요.";
  if (/LOCKED/.test(code)) return "답변이 있거나 마감된 질문은 수정할 수 없어요.";
  if (/CLOSED/.test(code)) return "답변 접수가 마감됐어요.";
  if (/NOT_FOUND|FORBIDDEN|AUTH_REQUIRED/.test(code)) return "질문이 없거나 열람 권한이 없습니다.";
  if (/INVALID/.test(code)) return "입력한 내용을 확인해 주세요.";
  return "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.";
}
export function questionPercent(count: number, total: number) {
  return total > 0 ? Math.round((count * 100) / total) : 0;
}

export const questionStatusLabel = (q: Question) =>
  q.hidden
    ? "숨김"
    : q.status === "draft"
      ? "임시저장"
      : q.status === "closed"
        ? "마감"
        : q.answerCount
          ? `답변 ${q.answerCount}`
          : "답변 기다리는 중";
