import { z } from "zod";

export const forumBoards = {
  general: "자유",
  anonymous: "익명",
  review: "경험담",
  magazine: "매거진",
  notice: "공지",
} as const;
export const forumTopics = {
  general: "일반",
  love: "애정",
  career: "진로",
  money: "재물",
  fortune: "총운",
} as const;
export const forumSpecialties = {
  all: "전체",
  saju: "사주",
  shinjeom: "신점",
  tarot: "타로",
} as const;
export const forumSorts = {
  latest: "최신순",
  popular: "누적 공감순",
  week: "주간 인기순",
  month: "월간 인기순",
} as const;
const board = z.enum(["general", "anonymous", "review", "magazine", "notice"]);
const topic = z.enum(["general", "love", "career", "money", "fortune"]);
const specialty = z.enum(["all", "saju", "shinjeom", "tarot"]);
const page = z.number().int().min(1).max(10000).default(1);
const requestId = z.string().uuid();
export const forumListSchema = z
  .object({
    board: z.enum(["all", ...board.options]).default("all"),
    topic: z.enum(["all", ...topic.options]).default("all"),
    specialty: specialty.default("all"),
    sort: z.enum(["latest", "popular", "week", "month"]).default("latest"),
    query: z.string().trim().max(80).default(""),
    page,
    scope: z.enum(["all", "mine", "commented"]).default("all"),
  })
  .strict();
export type ForumSearch = z.infer<typeof forumListSchema>;
export const forumDefaultSearch: ForumSearch = forumListSchema.parse({});
/** Route URL state is untrusted; invalid individual fields fall back independently. */
export function forumSearch(raw: Record<string, unknown>): ForumSearch {
  const result = { ...forumDefaultSearch };
  for (const key of Object.keys(result) as (keyof ForumSearch)[]) {
    const value = key === "page" && typeof raw[key] === "string" ? Number(raw[key]) : raw[key];
    const parsed = forumListSchema.shape[key].safeParse(value);
    if (parsed.success) Object.assign(result, { [key]: parsed.data });
  }
  return result;
}
export const forumDetailSchema = z.object({ postId: z.string().uuid(), page }).strict();
export const forumSaveSchema = z
  .object({
    postId: z.string().uuid().nullable(),
    board,
    topic,
    specialty,
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(10000),
    revision: z.number().int().min(0),
    requestId,
  })
  .strict();
export const forumPublicationSchema = z
  .object({
    postId: z.string().uuid(),
    action: z.enum(["publish", "unpublish", "delete"]),
    revision: z.number().int().min(1),
    requestId,
  })
  .strict();
export const forumCommentSchema = z
  .object({
    postId: z.string().uuid(),
    commentId: z.string().uuid().nullable(),
    parentId: z.string().uuid().nullable(),
    body: z.string().trim().max(2000),
    revision: z.number().int().min(0),
    delete: z.boolean(),
    requestId,
  })
  .strict()
  .refine((v) => v.delete || v.body.length > 0, "댓글을 입력해 주세요.");
export const forumReactionSchema = z
  .object({
    postId: z.string().uuid(),
    targetKind: z.enum(["post", "comment"]),
    targetId: z.string().uuid(),
    liked: z.boolean(),
    requestId,
  })
  .strict();
export const forumReportSchema = forumReactionSchema
  .omit({ liked: true })
  .extend({
    reason: z.enum(["privacy", "abuse", "spam", "other"]),
    detail: z.string().trim().min(5).max(500),
  })
  .strict();
export const forumModerationSchema = z
  .object({
    reportId: z.string().uuid(),
    hidden: z.boolean(),
    note: z.string().trim().min(5).max(500),
    revision: z.number().int().min(1),
    targetRevision: z.number().int().min(1),
    requestId,
  })
  .strict();
export const forumPageSchema = z
  .object({ page, status: z.enum(["all", "open", "resolved"]).default("all") })
  .strict();
export type ForumPost = {
  id: string;
  board: keyof typeof forumBoards;
  topic: keyof typeof forumTopics;
  specialty: keyof typeof forumSpecialties;
  title: string;
  body: string;
  alias: string;
  createdAt: string;
  publishedAt: string | null;
  revision: number;
  canEdit: boolean;
  commentCount: number;
  reactionCount: number;
  viewCount?: number;
  liked: boolean;
  hidden?: boolean;
  published?: boolean;
};
export type ForumComment = {
  id: string;
  parentId: string | null;
  body: string;
  alias: string;
  createdAt: string;
  revision: number;
  canEdit: boolean;
  reactionCount: number;
  liked: boolean;
};
export type ForumPage = { items: ForumPost[]; total: number; page: number; size: number };
export type ForumDetail = {
  post: ForumPost;
  comments: ForumComment[];
  total: number;
  page: number;
  size: number;
};
export type ForumReport = {
  id: string;
  postId: string;
  targetKind: "post" | "comment";
  targetId: string;
  reason: string;
  detail: string;
  reportedText: string;
  targetText: string;
  targetRevision: number;
  status: "open" | "resolved";
  revision: number;
  resolution: string | null;
  hidden: boolean;
  deleted: boolean;
  history: { action: string; reason: string; createdAt: string }[];
};
export type ForumReports = { items: ForumReport[]; total: number; page: number; size: number };
