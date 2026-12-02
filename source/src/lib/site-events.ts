import { z } from "zod";

export const eventPhases = {
  all: "전체",
  upcoming: "예정",
  ongoing: "진행 중",
  ended: "종료",
} as const;
export type EventPhase = Exclude<keyof typeof eventPhases, "all">;
export const eventImages = { stars: "별빛", lantern: "등불" } as const;
export type EventImage = keyof typeof eventImages;
export type EventSearch = { phase: keyof typeof eventPhases; query: string; page: number };
export function eventSearch(raw: Record<string, unknown>): EventSearch {
  const page = Number(raw.page);
  return {
    phase:
      typeof raw.phase === "string" && Object.hasOwn(eventPhases, raw.phase)
        ? (raw.phase as EventSearch["phase"])
        : "all",
    query: typeof raw.query === "string" ? raw.query.trim().slice(0, 80) : "",
    page: Number.isSafeInteger(page) ? Math.max(1, Math.min(10000, page)) : 1,
  };
}
export function eventHref(search: EventSearch) {
  return (
    "/events?" +
    new URLSearchParams({ phase: search.phase, query: search.query, page: String(search.page) })
  );
}
export const eventListSchema = z
  .object({
    phase: z.enum(["all", "upcoming", "ongoing", "ended"]),
    query: z.string().max(80),
    page: z.number().int().min(1).max(10000),
  })
  .strict();
export const eventIdSchema = z.object({ id: z.string().uuid() }).strict();
const text = (max: number) => z.string().trim().min(1).max(max);
export const eventSaveSchema = z
  .object({
    id: z.string().uuid().nullable(),
    title: text(120),
    summary: text(240),
    body: text(12000),
    terms: text(4000),
    imageKey: z.enum(["stars", "lantern"]),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    revision: z.number().int().min(0),
    reason: text(240),
    requestId: z.string().uuid(),
  })
  .strict()
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), {
    message: "종료 시각은 시작 시각 뒤여야 합니다.",
  });
export const eventPublishSchema = z
  .object({
    id: z.string().uuid(),
    publish: z.boolean(),
    revision: z.number().int().min(1),
    publicationRevision: z.number().int().min(0),
    reason: text(240),
    requestId: z.string().uuid(),
  })
  .strict();
export function eventValidate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw Error("제목·본문·기간과 입력 내용을 확인해 주세요.");
  return result.data;
}
export function eventError(message: string) {
  if (/SUPPORT_AUTH_REQUIRED/.test(message)) return "다시 로그인해 주세요.";
  if (/SUPPORT_FORBIDDEN/.test(message)) return "관리자만 처리할 수 있습니다.";
  if (/EVENT_NOT_FOUND/.test(message)) return "이벤트를 찾을 수 없거나 게시가 중단되었습니다.";
  if (/EVENT_CONFLICT/.test(message))
    return "다른 변경이 먼저 저장되었습니다. 최신 내용을 불러와 확인해 주세요.";
  if (/SUPPORT_REQUEST_CONFLICT/.test(message))
    return "이전 요청과 내용이 다릅니다. 입력 내용을 확인해 주세요.";
  if (/EVENT_INVALID|SUPPORT_INVALID/.test(message)) return "입력 내용과 기간을 확인해 주세요.";
  return "이벤트를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
export function safeEventReadError(error: unknown) {
  const allowed: string[] = [
    "SUPPORT_AUTH_REQUIRED",
    "SUPPORT_FORBIDDEN",
    "EVENT_NOT_FOUND",
    "EVENT_CONFLICT",
    "EVENT_INVALID",
  ].map(eventError);
  return error instanceof Error && allowed.includes(error.message) ? error.message : eventError("");
}
export type SiteEvent = {
  id: string;
  title: string;
  summary: string;
  body?: string;
  terms?: string;
  imageKey: EventImage;
  startsAt: string;
  endsAt: string;
  phase: EventPhase;
  trialOnly: true;
  published: boolean;
  publishedAt: string | null;
  revision?: number;
  publicationRevision?: number;
  publishedRevision?: number | null;
  hasUnpublishedChanges?: boolean;
};
export type EventPage = {
  items: SiteEvent[];
  total: number;
  page: number;
  size: number;
  serverNow: string;
};
export type EventDetail = {
  event: SiteEvent;
  history: {
    action: "saved" | "published" | "unpublished";
    revision: number;
    publicationRevision: number;
    reason: string;
    createdAt: string;
  }[];
  serverNow: string;
};
export type EventMutation = {
  id: string;
  revision: number;
  publicationRevision: number;
  published?: boolean;
};
export function eventDate(value: string) {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
export function eventLocalInput(value: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
