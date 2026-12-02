import { z } from "zod";
import { isSafeCatalogUrl } from "./catalog-input";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";

const uuid = z.uuid();
const revision = z.number().int().nonnegative();
const page = z.number().int().min(1).max(1000);
const timestamp = z
  .string()
  .refine((value) => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)));
const url = z.string().min(1).max(2048).refine(isSafeCatalogUrl);
const text = z.string().trim().min(5).max(500);
export const linkReportReasons = ["privacy", "abuse", "spam", "other"] as const;
export const linkReportReasonLabels = {
  privacy: "개인정보",
  abuse: "부적절한 내용",
  spam: "광고·스팸",
  other: "기타",
} as const;
export const linkReportStatuses = ["all", "open", "resolved"] as const;
export const linkReportStatusLabels = {
  all: "전체",
  open: "검토 대기",
  resolved: "검토 완료",
} as const;
export const linkModerationActions = ["keep", "hide", "restore"] as const;
export const linkModerationActionLabels = {
  keep: "검토 완료",
  hide: "숨기기",
  restore: "숨김 해제",
} as const;
export const linkReportInputSchema = z
  .object({
    linkId: uuid,
    linkRevision: revision,
    reason: z.enum(linkReportReasons),
    detail: text,
    requestId: uuid,
  })
  .strict();
export const linkMyReportsInputSchema = z
  .object({ counselorId: uuid, linkId: uuid.nullable().default(null), page: page.default(1) })
  .strict();
export const linkReportsInputSchema = z
  .object({
    status: z.enum(linkReportStatuses).default("open"),
    counselorId: uuid.nullable().default(null),
    query: z.string().trim().max(80).default(""),
    page: page.default(1),
  })
  .strict();
export const linkReportGetInputSchema = z
  .object({ reportId: uuid, auditPage: page.default(1) })
  .strict();
export const linkModerateInputSchema = z
  .object({
    reportId: uuid,
    reportRevision: revision,
    linkRevision: revision,
    moderationRevision: revision,
    action: z.enum(linkModerationActions),
    reason: text,
    confirmed: z.literal(true),
    requestId: uuid,
  })
  .strict();
export type LinkReportInput = z.infer<typeof linkReportInputSchema>;
export type LinkMyReportsInput = z.infer<typeof linkMyReportsInputSchema>;
export type LinkReportsInput = z.infer<typeof linkReportsInputSchema>;
export type LinkModerateInput = z.infer<typeof linkModerateInputSchema>;
export const hiddenLinksInputSchema = linkReportsInputSchema.omit({ status: true }).strict();
export const linkRestoreInputSchema = linkModerateInputSchema
  .omit({ reportId: true, reportRevision: true, action: true })
  .extend({ linkId: uuid })
  .strict();
export type LinkRestoreInput = z.infer<typeof linkRestoreInputSchema>;
export type LinkModerationSearch = LinkReportsInput & {
  reportId: string | null;
  view: "reports" | "hidden";
  linkId: string | null;
};
export function parseLinkModerationSearch(raw: Record<string, unknown>): LinkModerationSearch {
  const validPage =
    typeof raw.page === "number"
      ? raw.page
      : typeof raw.page === "string" && /^\d+$/.test(raw.page)
        ? Number(raw.page)
        : 1;
  return {
    status: z.enum(linkReportStatuses).catch("open").parse(raw.status),
    counselorId: uuid.nullable().catch(null).parse(raw.counselorId),
    query: typeof raw.query === "string" ? raw.query.trim().slice(0, 80) : "",
    page: page.catch(1).parse(validPage),
    reportId: uuid.nullable().catch(null).parse(raw.reportId),
    view: raw.view === "hidden" ? "hidden" : "reports",
    linkId: uuid.nullable().catch(null).parse(raw.linkId),
  };
}

export const linkReportAckSchema = z
  .object({
    actorId: uuid,
    reportId: uuid,
    linkId: uuid,
    linkRevision: revision,
    status: z.enum(["open", "resolved"]),
    reportRevision: revision,
    duplicate: z.boolean(),
  })
  .strict();
export const linkOwnReportSchema = z
  .object({
    id: uuid,
    linkId: uuid,
    counselorId: uuid,
    linkRevision: revision,
    label: z.string().min(1).max(80),
    url,
    reason: z.enum(linkReportReasons),
    detail: z.string().min(5).max(500),
    status: z.enum(["open", "resolved"]),
    resolution: z.enum(linkModerationActions).nullable(),
    revision,
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();
export const linkCurrentStateSchema = z
  .object({
    id: uuid,
    revision,
    label: z.string().min(1).max(80),
    url,
    deleted: z.boolean(),
    hidden: z.boolean(),
    moderationRevision: revision,
    counselorActive: z.boolean(),
  })
  .strict();
export const linkAuditSchema = z
  .object({
    id: uuid,
    action: z.enum(linkModerationActions),
    reason: z.string().min(5).max(500),
    label: z.string().min(1).max(80),
    url,
    createdAt: timestamp,
    reportRevision: revision,
    linkRevision: revision,
    moderationRevision: revision,
  })
  .strict();
export const linkAdminReportSchema = linkOwnReportSchema
  .extend({
    counselorName: z.string(),
    current: linkCurrentStateSchema,
    audit: z.array(linkAuditSchema).max(20),
    auditTotal: z.number().int().nonnegative(),
  })
  .strict()
  .refine((item) => item.current.id === item.linkId && item.audit.length <= item.auditTotal);
export const linkMyReportsResultSchema = z
  .object({
    actorId: uuid,
    items: z.array(linkOwnReportSchema).max(10),
    total: z.number().int().nonnegative(),
    page,
    size: z.literal(10),
  })
  .strict();
export const linkReportsResultSchema = z
  .object({
    actorId: uuid,
    canModerate: z.boolean(),
    items: z.array(linkAdminReportSchema).max(10),
    counselors: z.array(z.object({ id: uuid, name: z.string() }).strict()),
    total: z.number().int().nonnegative(),
    page,
    size: z.literal(10),
  })
  .strict();
export const linkReportGetResultSchema = z
  .object({
    actorId: uuid,
    canModerate: z.boolean(),
    item: linkAdminReportSchema,
    auditPage: page,
    auditSize: z.literal(20),
  })
  .strict();
export const linkModerateAckSchema = z
  .object({
    actorId: uuid,
    reportId: uuid,
    reportRevision: revision,
    linkId: uuid,
    linkRevision: revision,
    moderationRevision: revision,
    action: z.enum(linkModerationActions),
  })
  .strict();
export const hiddenLinkAuditSchema = linkAuditSchema
  .omit({ reportRevision: true })
  .extend({ action: z.enum(["hide", "restore"]) })
  .strict();
export const hiddenLinkSchema = linkCurrentStateSchema
  .extend({
    counselorId: uuid,
    counselorName: z.string(),
    audit: z.array(hiddenLinkAuditSchema).max(20),
    auditTotal: z.number().int().nonnegative(),
  })
  .strict()
  .refine((item) => item.hidden && !item.deleted && item.audit.length <= item.auditTotal);
export const hiddenLinksResultSchema = linkReportsResultSchema
  .extend({ items: z.array(hiddenLinkSchema).max(10) })
  .strict();
export const linkRestoreAckSchema = linkModerateAckSchema
  .omit({ reportId: true, reportRevision: true })
  .extend({ action: z.literal("restore") })
  .strict();
export type HiddenLink = z.infer<typeof hiddenLinkSchema>;
export type HiddenLinksResult = z.infer<typeof hiddenLinksResultSchema>;
export type LinkReportAck = z.infer<typeof linkReportAckSchema>;
export type LinkOwnReport = z.infer<typeof linkOwnReportSchema>;
export type LinkAdminReport = z.infer<typeof linkAdminReportSchema>;
export type LinkMyReportsResult = z.infer<typeof linkMyReportsResultSchema>;
export type LinkReportsResult = z.infer<typeof linkReportsResultSchema>;
export type LinkReportGetResult = z.infer<typeof linkReportGetResultSchema>;
export type LinkModerateAck = z.infer<typeof linkModerateAckSchema>;

export const linkModerationNotices = {
  authentication: AUTHENTICATION_REQUIRED_MESSAGE,
  forbidden: "이 작업을 할 권한이 없습니다.",
  unavailable: "현재 이 링크를 처리할 수 없습니다. 최신 내용을 확인해 주세요.",
  conflict: "다른 변경이 먼저 반영됐어요. 최신 내용을 확인해 주세요.",
  requestConflict: "이 요청의 내용이 달라졌어요. 최신 상태를 확인해 주세요.",
  invalid: "입력 내용을 확인해 주세요.",
  rateLimit: "신고가 잠시 제한됐어요. 잠시 후 다시 시도해 주세요.",
  unknown: "처리 결과를 확인하지 못했어요. 같은 요청으로 결과를 확인해 주세요.",
} as const;
export type LinkModerationFailure = keyof typeof linkModerationNotices;
const sqlFailures: Readonly<Record<string, Exclude<LinkModerationFailure, "unknown">>> = {
  LINK_AUTH_REQUIRED: "authentication",
  LINK_FORBIDDEN: "forbidden",
  LINK_UNAVAILABLE: "unavailable",
  LINK_CONFLICT: "conflict",
  LINK_REQUEST_CONFLICT: "requestConflict",
  LINK_INVALID: "invalid",
  LINK_RATE_LIMIT: "rateLimit",
};
export function linkModerationRpcNotice(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "P0001" &&
    "message" in error &&
    typeof error.message === "string" &&
    Object.hasOwn(sqlFailures, error.message)
  )
    return linkModerationNotices[sqlFailures[error.message]];
  return linkModerationNotices.unknown;
}
export function classifyLinkModerationFailure(error: unknown): LinkModerationFailure {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  for (const key of Object.keys(linkModerationNotices) as LinkModerationFailure[])
    if (message === linkModerationNotices[key]) return key;
  return "unknown";
}
export function safeLinkModerationError(error: unknown): string {
  return linkModerationNotices[classifyLinkModerationFailure(error)];
}
export function parseLinkModerationInput<T>(
  schema: { parse(value: unknown): T },
  value: unknown,
): T {
  try {
    return schema.parse(value);
  } catch {
    throw Error(linkModerationNotices.invalid);
  }
}
export function linkCurrentStatus(item: LinkAdminReport["current"]): string {
  if (item.deleted) return "삭제됨";
  if (!item.counselorActive) return item.hidden ? "상담사 비공개 · 링크 숨김" : "상담사 비공개";
  return item.hidden ? "숨김" : "공개";
}
