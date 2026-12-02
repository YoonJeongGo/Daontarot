import { z } from "zod";
import { qwfNotice, safeQwfReadError, type QwfItem } from "./question-workflows";
const id = z.string().uuid();
export const qwrListSchema = z
  .object({
    scope: z.enum(["all", "public", "mine", "participating"]).default("public"),
    kind: z.enum(["all", "text", "choice"]).default("all"),
    status: z.enum(["all", "open", "closed"]).default("all"),
    sort: z.enum(["recent", "deadline", "answers"]).default("recent"),
    page: z.number().int().min(1).max(10000).default(1),
  })
  .strict();
export type QwrFilters = z.infer<typeof qwrListSchema>;
export type QwrSearch = QwrFilters & { id?: string; write?: boolean; position: number };
export function readQwrSearch(raw: Record<string, unknown>): QwrSearch {
  const valid = qwrListSchema.safeParse({
    scope: raw.scope ?? "public",
    kind: raw.kind ?? "all",
    status: raw.status ?? "all",
    sort: raw.sort ?? "recent",
    page: Number(raw.page ?? 1),
  });
  return {
    ...(valid.success ? valid.data : qwrListSchema.parse({})),
    id: id.optional().catch(undefined).parse(raw.id),
    write: raw.write === true || raw.write === "true" ? true : undefined,
    position: Math.min(
      10000000,
      Math.max(0, Number.isFinite(Number(raw.position)) ? Number(raw.position) : 0),
    ),
  };
}
export function qwrHref(raw: QwrSearch) {
  const v = readQwrSearch(raw),
    p = new URLSearchParams();
  for (const k of ["scope", "kind", "status", "sort"] as const)
    if (v[k] !== qwrListSchema.parse({})[k]) p.set(k, v[k]);
  if (v.page !== 1) p.set("page", String(v.page));
  if (v.id) p.set("id", v.id);
  if (v.write) p.set("write", "true");
  if (v.position) p.set("position", String(v.position));
  return "/question-requests" + (p.size ? "?" + p : "");
}
const content = {
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  options: z.array(z.string().trim().min(1).max(80)).max(6),
};
export const qwrCreateSchema = z
  .object({ ...content, ticketId: id, kind: z.enum(["text", "choice"]), requestId: id })
  .strict()
  .refine((v) =>
    v.kind === "text"
      ? v.options.length === 0
      : v.options.length >= 2 &&
        new Set(v.options.map((s) => s.toLowerCase())).size === v.options.length,
  );
export const qwrEditSchema = z
  .object({ ...content, id, expectedRevision: z.number().int().positive(), requestId: id })
  .strict();
export const qwrIdSchema = z.object({ id }).strict();
export const qwrActionSchema = z
  .object({
    id,
    action: z.enum(["join", "answer", "close", "hide", "unhide"]),
    expectedRevision: z.number().int().positive(),
    counselorId: id.nullable(),
    body: z.string().trim().max(3000),
    choice: z.number().int().min(0).max(5).nullable(),
    reason: z.string().trim().max(500),
    requestId: id,
  })
  .strict();
export const qwrPolicySchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    deadlineMinutes: z.number().int().min(1).max(10080),
    targetCount: z.number().int().min(2).max(10),
    requestId: id,
  })
  .strict();
export type QwrPublic = {
  id: string;
  title: string;
  body: string;
  kind: "text" | "choice";
  options: string[];
  visibility: "public";
  hidden: boolean;
  status: "requested" | "accepted" | "answered" | "closed";
  revision: number;
  deadlineAt: string;
  deadlinePassed: boolean;
  closedReason: string | null;
  createdAt: string;
  updatedAt: string;
  targetCount: number;
  participantCount: number;
  answerCount: number;
  ownerAlias: string;
  policyVersion: number;
  isOwner: boolean;
  joined: boolean;
  myAnswer: boolean;
  canJoin: boolean;
  canAnswer: boolean;
  canEdit: boolean;
  choiceCounts: number[];
  answers: {
    body: string;
    choice: number | null;
    createdAt: string;
    counselor: { id: string; name: string; specialty: string } | null;
  }[];
  events?: { id: number; kind: string; createdAt: string }[];
  ticketId?: string;
  ticketState?: "available" | "held" | "consumed";
};
export type QwrItem = QwrPublic | (QwfItem & { visibility: "private"; targetCount: 1 });
export type QwrResult = { actorId: string | null; item: QwrItem; replayed?: boolean };
export type QwrList = {
  actorId: string | null;
  items: QwrItem[];
  total: number;
  page: number;
  size: number;
};
export type QwrOptions = {
  actorId: string;
  enabled: boolean;
  kind: "customer" | "counselor";
  tickets: {
    id: string;
    state: "available" | "held" | "consumed";
    revision: number;
    policyId: string;
    title: string;
    version: number;
    scope: "public" | "private";
    targetCount: number;
    deadlineMinutes: number;
  }[];
  counselors: { id: string; alias: string }[];
  myCounselors: { id: string; alias: string }[];
};
export type QwrAdmin = {
  actorId: string;
  page: number;
  size: number;
  total: number;
  items: {
    id: string;
    ownerAlias: string;
    status: QwrPublic["status"];
    hidden: boolean;
    revision: number;
    targetCount: number;
    answerCount: number;
    policyVersion: number;
    createdAt: string;
  }[];
};
export function qwrNotice(message: string) {
  if (/QWF_FULL/.test(message)) return "모집 인원이 찼어요.";
  if (/QWF_ALREADY_JOINED/.test(message)) return "이미 참여한 의뢰예요.";
  if (/QWF_ALREADY_ANSWERED/.test(message)) return "이미 답변을 보냈어요.";
  if (/QWF_EDIT_LOCKED|QWF_IMMUTABLE/.test(message))
    return "참여가 시작된 질문은 내용을 바꿀 수 없어요.";
  if (/QWF_POLICY_SCOPE/.test(message)) return "의뢰 방식에 맞는 이용권을 선택해 주세요.";
  return qwfNotice(message);
}
const safe = new Set<string>(
  [
    "QWF_FULL",
    "QWF_ALREADY_JOINED",
    "QWF_ALREADY_ANSWERED",
    "QWF_EDIT_LOCKED",
    "QWF_POLICY_SCOPE",
  ].map(qwrNotice),
);
export function safeQwrReadError(e: unknown) {
  return e instanceof Error && safe.has(e.message) ? e.message : safeQwfReadError(e);
}
export const qwrStatus = (q: QwrItem) =>
  q.status === "closed"
    ? "마감"
    : q.visibility === "public" && q.deadlinePassed
      ? "기한 종료"
      : q.visibility === "public"
        ? q.participantCount >= q.targetCount
          ? "답변 대기"
          : "모집 중"
        : q.status === "requested"
          ? "요청"
          : q.status === "answered"
            ? "답변 완료"
            : "진행";
