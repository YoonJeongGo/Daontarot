import { z } from "zod";
import { eventHref, type EventSearch } from "./site-events";

export const inviteRuleVersion = "event-invite-local-v1" as const;
export const inviteCodeSchema = z.string().regex(/^[a-f0-9]{32}$/);
export function inviteSearch(raw: Record<string, unknown>): { invite?: string } {
  const result = inviteCodeSchema.safeParse(raw.invite);
  return result.success ? { invite: result.data } : {};
}
export function inviteHref(eventId: string, search: EventSearch, code?: string) {
  const base = `/events/${eventId}` + eventHref(search).slice("/events".length);
  return base + (inviteCodeSchema.safeParse(code).success ? `&invite=${code}` : "");
}
const event = { eventId: z.string().uuid() };
const request = { requestId: z.string().uuid() };
export const inviteDashboardSchema = z
  .object({ ...event, code: inviteCodeSchema.nullable() })
  .strict();
export const inviteIssueSchema = z.object({ ...event, ...request }).strict();
export const inviteVisitSchema = z
  .object({ ...event, code: inviteCodeSchema, visitId: z.string().uuid() })
  .strict();
export const inviteLoginSchema = inviteVisitSchema.extend(request);
export const inviteJoinSchema = z
  .object({
    ...event,
    ...request,
    code: inviteCodeSchema,
    ruleVersion: z.literal(inviteRuleVersion),
    publicationRevision: z.number().int().min(1),
  })
  .strict();
export const inviteChangeSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().min(1),
    reason: z.string().trim().min(1).max(240),
    ...request,
  })
  .strict();
export const inviteAdminSchema = z
  .object({ ...event, page: z.number().int().min(1).max(10000) })
  .strict();
export function inviteValidate<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw Error("초대 정보와 입력 내용을 확인해 주세요.");
  return parsed.data;
}
const errors: Record<string, string> = {
  SUPPORT_AUTH_REQUIRED: "다시 로그인해 주세요.",
  SUPPORT_FORBIDDEN: "관리자만 처리할 수 있습니다.",
  SUPPORT_REQUEST_CONFLICT: "이전 요청과 내용이 다릅니다. 입력 내용을 확인해 주세요.",
  INVITE_CUSTOMER_REQUIRED: "고객 계정에서 참여할 수 있습니다.",
  INVITE_UNAVAILABLE: "지금은 이 초대를 이용할 수 없습니다.",
  INVITE_SELF: "내 초대 코드로는 참여할 수 없습니다.",
  INVITE_VISIT_REQUIRED: "초대 주소를 다시 열어 주세요.",
  INVITE_LOGIN_REQUIRED: "로그인 확인 후 다시 참여해 주세요.",
  INVITE_TERMS_CHANGED: "참여 조건이 변경되었습니다. 새로 불러와 확인해 주세요.",
  INVITE_ALREADY_ATTRIBUTED: "이미 다른 초대로 참여한 이벤트입니다.",
  INVITE_CANCELLED: "취소한 참여는 다시 신청할 수 없습니다.",
  INVITE_NOT_FOUND: "초대 또는 참여 내역을 찾을 수 없습니다.",
  INVITE_CONFLICT: "다른 변경이 먼저 저장되었습니다. 최신 상태를 확인해 주세요.",
  INVITE_INVALID: "초대 정보와 입력 내용을 확인해 주세요.",
  INVITE_VISIT_LIMIT: "잠시 후 초대 주소를 다시 열어 주세요.",
};
export function inviteError(message: string) {
  return (
    Object.entries(errors).find(([key]) => message.includes(key))?.[1] ??
    "초대 정보를 처리하지 못했습니다. 다시 시도해 주세요."
  );
}
export function safeInviteError(error: unknown) {
  return error instanceof Error && Object.values(errors).includes(error.message)
    ? error.message
    : inviteError("");
}
export type InviteRule = {
  version: typeof inviteRuleVersion;
  trialOnly: true;
  rewardAmount: 0;
  qualification: "explicit-participation";
  cancellation: "terminal";
  attribution: "first-explicit-participation";
};
export type InviteCode = {
  id: string;
  code: string;
  state: "active" | "revoked";
  revision: number;
  createdAt: string;
  revokedAt: string | null;
  visits: number;
  logins: number;
  joined: number;
  qualified: number;
  cancelled: number;
};
export type InviteParticipation = {
  id: string;
  state: "joined" | "cancelled";
  revision: number;
  joinedAt: string;
  qualifiedAt: string;
  cancelledAt: string | null;
  ruleVersion: typeof inviteRuleVersion;
};
export type InviteAudit = {
  action: string;
  reason: string;
  createdAt: string;
  actorId?: string | null;
  codeId?: string;
  participationId?: string | null;
};
export type InviteDashboard = {
  rule: InviteRule;
  eventAvailable: boolean;
  publicationRevision: number;
  ownCode: InviteCode | null;
  participation: InviteParticipation | null;
  incoming: { available: boolean; self: boolean; loginObserved: boolean } | null;
  history: InviteAudit[];
  serverNow: string;
};
export type InviteVisit = { available: true; rule: InviteRule; publicationRevision: number };
export type InviteAdmin = {
  rule: InviteRule;
  codes: (InviteCode & { ownerId: string })[];
  participants: (InviteParticipation & { participantId: string; codeId: string })[];
  history: InviteAudit[];
  total: number;
  page: number;
  size: number;
  historyLimit: number;
  serverNow: string;
};
export const inviteActionLabels: Record<string, string> = {
  issued: "코드 발급",
  visited: "주소 방문",
  login_observed: "로그인 확인",
  joined: "참여",
  qualified: "시험 조건 충족",
  cancelled: "참여 취소",
  revoked: "코드 철회",
};

/** Anonymous, code-scoped visit nonce; it never represents a member or signup. */
export function inviteVisitId(code: string) {
  const key = `daon:event-invite:visit:${code}`;
  try {
    const old = sessionStorage.getItem(key);
    if (old && z.string().uuid().safeParse(old).success) return old;
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}
