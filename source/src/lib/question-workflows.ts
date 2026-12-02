import { z } from "zod";
import { questionSaveSchema } from "./questions";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";
const id = z.string().uuid();
export const qwfPageSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export const qwfCreateSchema = z
  .object({
    ticketId: id,
    counselorId: id,
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(5000),
    kind: z.enum(["text", "choice"]),
    options: z.array(z.string().trim().min(1).max(80)).max(6),
    requestId: id,
  })
  .strict()
  .refine(
    (v) =>
      questionSaveSchema.safeParse({
        questionId: null,
        title: v.title,
        body: v.body,
        kind: v.kind,
        options: v.options,
        visibility: "private",
        recipientId: v.counselorId,
        anonymous: false,
        publish: true,
        revision: 0,
        requestId: v.requestId,
      }).success,
    "질문과 선택지를 확인해 주세요.",
  );
export const qwfActionSchema = z
  .object({
    id,
    action: z.enum(["accept", "answer", "close"]),
    expectedRevision: z.number().int().positive(),
    body: z.string().trim().max(3000),
    choice: z.number().int().min(0).max(5).nullable(),
    reason: z.string().trim().max(500),
    requestId: id,
  })
  .strict();
export const qwfPolicySchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    deadlineMinutes: z.number().int().min(1).max(10080),
    requestId: id,
  })
  .strict();
export const qwfIssueSchema = z.object({ ownerId: id, policyId: id, requestId: id }).strict();
export const qwfInspectSchema = z
  .object({ id, reason: z.string().trim().min(5).max(500), requestId: id })
  .strict();
export type QwfStatus = "requested" | "accepted" | "answered" | "closed";
export type QwfEvent = { id: number; kind: string; createdAt: string };
export type QwfItem = {
  id: string;
  ownerId: string;
  counselorId: string;
  counselorUserId: string;
  ownerAlias: string;
  counselorAlias: string;
  title: string;
  body: string;
  kind: "text" | "choice";
  options: string[];
  status: QwfStatus;
  revision: number;
  deadlineAt: string;
  closedReason: "customer" | "counselor" | "admin" | "expired" | null;
  ticketId: string;
  policyId: string;
  policyVersion: number;
  createdAt: string;
  updatedAt: string;
  answer: { body: string; choice: number | null; createdAt: string } | null;
  events: QwfEvent[];
};
export type QwfResult = {
  actorId: string;
  item?: QwfItem;
  id?: string;
  status?: QwfStatus;
  revision?: number;
  replayed: boolean;
};
export type QwfTicket = {
  id: string;
  policyId: string;
  policyVersion: number;
  title: string;
  deadlineMinutes: number;
  state: "available" | "held" | "consumed";
  revision: number;
};
export type QwfDashboard = {
  actorId: string;
  enabled: boolean;
  kind: "customer" | "counselor";
  items: QwfItem[];
  tickets: QwfTicket[];
  counselors: { id: string; alias: string }[];
  page: number;
  size: number;
  total: number;
};
export type QwfAdminDashboard = {
  actorId: string;
  enabled: boolean;
  policies: { id: string; title: string; version: number; deadlineMinutes: number }[];
  participants: { id: string; alias: string }[];
  items: Pick<
    QwfItem,
    "id" | "ownerId" | "counselorUserId" | "status" | "revision" | "deadlineAt" | "policyVersion"
  >[];
  events: (QwfEvent & {
    questionId: string | null;
    ticketId: string;
    ownerId: string;
    policyVersion: number;
    actorId: string;
    reason: string | null;
  })[];
  page: number;
  size: number;
  total: number;
};
export const qwfStatusLabel: Record<QwfStatus, string> = {
  requested: "요청",
  accepted: "진행",
  answered: "답변 완료",
  closed: "마감",
};
export const qwfEventLabel: Record<string, string> = {
  issue: "이용권 발급",
  hold: "이용권 보류",
  accept: "의뢰 수락",
  consume: "이용권 사용",
  restore: "이용권 복원",
  close: "마감",
  inspect: "감사 열람",
};
export function qwfNotice(error: string) {
  if (/QWF_STALE/.test(error)) return "내용이 변경됐어요. 새로고침 후 확인해 주세요.";
  if (/QWF_DISABLED/.test(error)) return "현재 의뢰를 접수하지 않아요.";
  if (/QWF_TICKET_UNAVAILABLE/.test(error)) return "사용 가능한 이용권을 선택해 주세요.";
  if (/QWF_COUNSELOR_UNAVAILABLE/.test(error)) return "현재 의뢰를 받을 수 없는 상담사예요.";
  if (/QWF_REASON_REQUIRED/.test(error)) return "처리 사유를 5자 이상 입력해 주세요.";
  if (/QWF_CLOSED|QWF_STATE/.test(error))
    return "현재 상태에서는 처리할 수 없어요. 새로고침해 주세요.";
  if (/FORBIDDEN|NOT_FOUND|AUTH_REQUIRED|permission denied/.test(error))
    return "이 요청에 접근할 권한이 없어요.";
  if (/SUPPORT_REQUEST_CONFLICT/.test(error))
    return "이전 요청과 내용이 달라요. 새로고침 후 확인해 주세요.";
  return "요청을 처리하지 못했어요. 입력을 확인하고 다시 시도해 주세요.";
}
const qwfReadNotices = new Set([
  AUTHENTICATION_REQUIRED_MESSAGE,
  ...[
    "QWF_STALE",
    "QWF_DISABLED",
    "QWF_TICKET_UNAVAILABLE",
    "QWF_COUNSELOR_UNAVAILABLE",
    "QWF_REASON_REQUIRED",
    "QWF_CLOSED",
    "QWF_FORBIDDEN",
    "SUPPORT_REQUEST_CONFLICT",
  ].map(qwfNotice),
]);
/** Only exact locally authored notices may cross the reader boundary. */
export function safeQwfReadError(error: unknown) {
  return error instanceof Error && qwfReadNotices.has(error.message)
    ? error.message
    : "질문 의뢰를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.";
}
