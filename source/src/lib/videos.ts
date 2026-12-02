import { z } from "zod";
import {
  CHOICE_CONTENT_VERSION,
  choiceContentKeySchema,
  choiceContentVersions,
  choiceDefinitionSchema,
  playSessionSchema,
  sameChoiceContent,
  type PlayCatalogItem,
} from "./play-content";

export const VIDEO_ASSET_KEY = "daon-synthetic-video-v1" as const;
export const VIDEO_MEDIA_PATH = "/test-media/daon-synthetic-video.webm";
export const VIDEO_DURATION_MS = 11817;
export type VideoItem = {
  id: string;
  title: string;
  introduction: string;
  mediaPath: string;
  durationMs: number;
  isTest: boolean;
  publishedRevision: number;
  publicationRevision?: number;
  choiceContentKey?: string | null;
  choiceContentVersion?: number | null;
  choiceAvailable?: boolean;
};
export type VideoManaged = Omit<VideoItem, "mediaPath"> & {
  assetKey: typeof VIDEO_ASSET_KEY;
  rightsConfirmed: boolean;
  revision: number;
  published: boolean;
  publicationRevision: number;
  publishedChoiceContentKey?: string | null;
  publishedChoiceContentVersion?: number | null;
};
export type VideoProgress = {
  videoId: string;
  positionMs: number;
  contentRevision: number;
  revision: number;
  deleted: boolean;
  updatedAt: string | null;
};
export type VideoHistoryItem = VideoProgress & { video: VideoItem | null };
export type VideoAudit = {
  id: number;
  action: "create" | "edit" | "publish" | "unpublish" | "link";
  reason: string;
  createdAt: string;
  revision: number;
  publicationRevision: number;
  actorId?: string;
  beforeState?: VideoManaged | null;
  afterState?: VideoManaged | null;
};
const uuid = z.string().uuid(),
  revision = z.number().int().min(0).max(2147483647);
export const videoIdSchema = z.object({ id: uuid }).strict();
export const videoSaveSchema = z
  .object({
    id: uuid.nullable(),
    title: z.string().trim().min(1).max(80),
    introduction: z.string().trim().min(1).max(1000),
    assetKey: z.literal(VIDEO_ASSET_KEY),
    rightsConfirmed: z.boolean(),
    revision,
    reason: z.string().trim().min(5).max(500),
    requestId: uuid,
  })
  .strict();
export const videoPublishSchema = z
  .object({
    id: uuid,
    publish: z.boolean(),
    revision: revision.min(1),
    publicationRevision: revision,
    reason: z.string().trim().min(5).max(500),
    requestId: uuid,
  })
  .strict();
export const videoProgressSchema = z
  .object({
    videoId: uuid,
    positionMs: z.number().int().min(0).max(VIDEO_DURATION_MS),
    contentRevision: revision.min(1),
    revision,
    requestId: uuid,
  })
  .strict();
export const videoDeleteSchema = z
  .object({ videoId: uuid, revision: revision.min(1), requestId: uuid })
  .strict();
export const videoChoiceLinkSaveSchema = z
  .object({
    videoId: uuid,
    choiceContentKey: choiceContentKeySchema.nullable(),
    revision: revision.min(1),
    reason: z.string().trim().min(5).max(500),
    requestId: uuid,
  })
  .strict();
export const videoChoiceContextInputSchema = z
  .object({
    videoId: uuid,
    key: choiceContentKeySchema,
    recordId: uuid.nullable().default(null),
  })
  .strict();
const choiceVersion = z.number().int().min(1);
const publicVideoSchema = z
  .object({
    id: uuid,
    title: z.string().min(1).max(80),
    introduction: z.string().max(1000),
    mediaPath: z.literal(VIDEO_MEDIA_PATH),
    durationMs: z.literal(VIDEO_DURATION_MS),
    isTest: z.boolean(),
    publishedRevision: revision.min(1),
    publicationRevision: revision.min(1),
    choiceContentKey: choiceContentKeySchema.nullable(),
    choiceContentVersion: choiceVersion.nullable(),
    choiceAvailable: z.boolean(),
  })
  .strict();
const choiceCatalogItemSchema = z
  .object({
    key: choiceContentKeySchema,
    title: z.string().min(1).max(40),
    introduction: z.string().max(180),
    category: z.string(),
    engine: z.literal("choice"),
    sortOrder: z.number().int(),
    availability: z.string().optional(),
    enabled: z.boolean().optional(),
    visible: z.boolean().optional(),
    revision: revision.optional(),
  })
  .strict();
export const videoChoiceOptionSchema = z
  .object({
    key: choiceContentKeySchema,
    title: z.string().min(1).max(40),
    introduction: z.string().max(180),
    contentVersion: z.literal(CHOICE_CONTENT_VERSION),
    content: choiceDefinitionSchema,
  })
  .strict()
  .refine(
    (value) =>
      sameChoiceContent(choiceContentVersions[value.contentVersion][value.key], value.content),
    "콘텐츠 버전을 확인해 주세요.",
  );
export const videoChoiceOptionsSchema = z
  .object({ items: z.array(videoChoiceOptionSchema).max(4) })
  .strict()
  .refine(
    (value) => new Set(value.items.map((item) => item.key)).size === value.items.length,
    "중복된 콘텐츠입니다.",
  );
export type VideoChoiceOption = z.infer<typeof videoChoiceOptionSchema>;
export const videoChoiceContextSchema = z
  .object({
    actorId: uuid,
    video: publicVideoSchema.nullable(),
    item: choiceCatalogItemSchema.nullable(),
    content: choiceDefinitionSchema.nullable(),
    contentVersion: choiceVersion.nullable(),
    available: z.boolean(),
    unavailableReason: z.string().nullable(),
    latestRecord: playSessionSchema.nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.available &&
      (!value.video ||
        !value.item ||
        !value.content ||
        value.contentVersion !== CHOICE_CONTENT_VERSION ||
        !value.video.choiceAvailable ||
        value.video.choiceContentKey !== value.item.key ||
        value.video.choiceContentVersion !== value.contentVersion)
    )
      ctx.addIssue({ code: "custom", message: "선택 연결을 확인해 주세요." });
    const key = value.latestRecord?.choice?.key ?? value.item?.key;
    const known =
      key && value.contentVersion ? choiceContentVersions[value.contentVersion]?.[key] : null;
    if (known && value.content && !sameChoiceContent(known, value.content))
      ctx.addIssue({ code: "custom", message: "선택 콘텐츠의 버전을 확인해 주세요." });
  });
export type VideoChoiceContext = z.infer<typeof videoChoiceContextSchema>;
export type VideoChoiceIntroduction = {
  key: string;
  version: number;
  title: string;
  introduction: string;
  description: string;
  stepCount: number;
  requiresLogin: true;
};

/** Public metadata only: never resolve from a draft, private record or guessed version. */
export function resolvePublicVideoChoiceIntroduction(
  video: VideoItem,
  publicItems: readonly PlayCatalogItem[],
): VideoChoiceIntroduction | null {
  const key = choiceContentKeySchema.safeParse(video.choiceContentKey);
  const version = choiceVersion.safeParse(video.choiceContentVersion);
  if (
    !uuid.safeParse(video.id).success ||
    !revision.min(1).safeParse(video.publicationRevision).success ||
    !revision.min(1).safeParse(video.publishedRevision).success ||
    video.choiceAvailable !== true ||
    !key.success ||
    !version.success
  )
    return null;
  const content = choiceContentVersions[version.data]?.[key.data];
  const matching = publicItems.filter((item) => item.key === key.data);
  if (!content || matching.length !== 1) return null;
  const parsed = choiceCatalogItemSchema.safeParse(matching[0]);
  if (
    !parsed.success ||
    parsed.data.enabled === false ||
    parsed.data.visible === false ||
    (parsed.data.availability !== undefined && parsed.data.availability !== "ready")
  )
    return null;
  return {
    key: key.data,
    version: version.data,
    title: parsed.data.title,
    introduction: parsed.data.introduction,
    description: content.description,
    stepCount: content.steps.length,
    requiresLogin: true,
  };
}
export function safeVideoPath(value: unknown): string | null {
  return value === VIDEO_MEDIA_PATH ? VIDEO_MEDIA_PATH : null;
}
export function videoTime(ms: number): string {
  const seconds = Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function videoError(message: string): string {
  if (/FORBIDDEN|permission denied/i.test(message)) return "이 작업을 할 권한이 없어요.";
  if (/AUTH|LOGIN|SESSION/i.test(message)) return "다시 로그인해 주세요.";
  if (/NOT_FOUND/i.test(message)) return "지금 볼 수 없는 영상이에요.";
  if (/CONFLICT|VERSION|LINK_CHANGED/i.test(message))
    return "기록이 변경됐어요. 최신 내용을 확인해 주세요.";
  if (/UNAVAILABLE/i.test(message)) return "지금은 연결된 콘텐츠를 이용할 수 없어요.";
  if (/RIGHTS_REQUIRED/i.test(message)) return "영상 사용 권리를 확인해 주세요.";
  if (/INVALID/i.test(message)) return "입력한 내용이나 재생 위치를 확인해 주세요.";
  if (/LIMIT/i.test(message)) return "등록 가능한 영상 수를 초과했어요.";
  return "요청을 처리하지 못했어요. 다시 시도해 주세요.";
}
