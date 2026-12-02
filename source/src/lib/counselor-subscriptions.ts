import { z } from "zod";
export const alertKinds = ["return", "flash_trial"] as const;
export type AlertKind = (typeof alertKinds)[number];
export const alertKindLabels: Record<AlertKind, string> = {
  return: "휴가 복귀",
  flash_trial: "특가 알림 시험",
};
export type CounselorSubscription = {
  counselorId: string;
  counselorName: string | null;
  available: boolean;
  kind: AlertKind;
  active: boolean;
  revision: number;
};
export type CounselorAlert = {
  id: string;
  counselorId: string;
  counselorName: string;
  kind: AlertKind;
  title: string;
  startsAt: string;
  endsAt: string;
  isTest: boolean;
  published: boolean;
  revision: number;
  dispatchedAt: string | null;
  phase: "unpublished" | "scheduled" | "active" | "ended";
};
export type AlertManagement = {
  actorId: string;
  isAdmin: boolean;
  serverTime: string;
  counselors: { id: string; name: string; active: boolean }[];
  items: CounselorAlert[];
  runs: {
    id: string;
    started_at: string;
    finished_at: string | null;
    execution_role: string;
    processed: number;
    delivered: number;
    failed: number;
  }[];
};
const uuid = z.string().uuid(),
  revision = z.number().int().min(0).max(2147483647);
export const subscriptionListSchema = z
  .object({ counselorId: uuid.nullable().default(null) })
  .strict();
export const subscriptionSetSchema = z
  .object({
    counselorId: uuid,
    kind: z.enum(alertKinds),
    active: z.boolean(),
    revision,
    requestId: uuid,
  })
  .strict();
export const alertIdSchema = z.object({ id: uuid }).strict();
export const alertSaveSchema = z
  .object({
    id: uuid.nullable(),
    counselorId: uuid,
    kind: z.enum(alertKinds),
    title: z.string().trim().min(1).max(80),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    isTest: z.boolean(),
    revision,
    requestId: uuid,
  })
  .strict()
  .refine(
    (d) =>
      new Date(d.endsAt).getTime() > new Date(d.startsAt).getTime() &&
      new Date(d.endsAt).getTime() - new Date(d.startsAt).getTime() <= 90 * 86400000 &&
      (d.kind !== "flash_trial" || d.isTest),
  );
export const alertPublishSchema = z
  .object({ id: uuid, publish: z.boolean(), revision: revision.min(1), requestId: uuid })
  .strict();
export function alertError(message: string) {
  if (/AUTH_REQUIRED/.test(message)) return "다시 로그인해 주세요.";
  if (/FORBIDDEN/.test(message)) return "이 작업을 할 권한이 없어요.";
  if (/BOOKING_CONFLICT/.test(message))
    return "예약과 겹치는 휴가는 게시할 수 없어요. 다른 시간을 선택해 주세요.";
  if (/VACATION_OVERLAP/.test(message)) return "이미 게시한 휴가와 겹쳐요.";
  if (/FUTURE_REQUIRED/.test(message)) return "공개된 선생님과 앞으로의 시간을 선택해 주세요.";
  if (/IMMUTABLE/.test(message)) return "게시 중이거나 알림을 보낸 일정은 수정할 수 없어요.";
  if (/UNAVAILABLE/.test(message)) return "지금 볼 수 없는 알림이에요.";
  if (/CONFLICT/.test(message)) return "내용이 변경됐어요. 최신 내용을 확인해 주세요.";
  if (/LIMIT/.test(message)) return "등록 가능한 개수를 초과했어요.";
  return "요청을 처리하지 못했어요. 입력 내용을 확인해 주세요.";
}
const alertReadNotices = new Set([
  "다시 로그인해 주세요.",
  "이 작업을 할 권한이 없어요.",
  "지금 볼 수 없는 알림이에요.",
]);
/** Preserve only exact local read notices, never database or transport details. */
export function safeCounselorAlertReadError(error: unknown) {
  if (error instanceof Error) {
    if (error.message === "계정이 변경되었습니다.") return "다시 로그인해 주세요.";
    if (alertReadNotices.has(error.message)) return error.message;
  }
  return "알림 정보를 불러오지 못했어요. 다시 시도해 주세요.";
}
export function alertDate(value: string) {
  return new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}
export function alertLocalInput(value: string) {
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
