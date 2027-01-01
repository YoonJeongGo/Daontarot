import { z } from "zod";
export const intentKinds = ["prediction", "wish"] as const;
export type IntentKind = (typeof intentKinds)[number];
export const intentTopics = {
  life: "일상",
  love: "관계",
  career: "일·공부",
  money: "경제",
  society: "사회",
} as const;
export type IntentPost = {
  id: string;
  kind: IntentKind;
  title: string;
  body: string;
  topic: keyof typeof intentTopics;
  visibility: "public" | "private";
  targetDate: string | null;
  revision: number;
  hidden: boolean;
  createdAt: string;
  publishedAt: string | null;
  firstPublishedAt: string | null;
  canEdit: boolean;
  contentLocked: boolean;
  alias: string;
  counselorId: string | null;
  commentCount: number;
  reactionCount: number;
  liked: boolean;
};
export type IntentComment = {
  id: string;
  parentId: string | null;
  body: string;
  revision: number;
  createdAt: string;
  canEdit: boolean;
  alias: string;
  reactionCount: number;
  liked: boolean;
};
export type IntentPage = { items: IntentPost[]; total: number; page: number; size: number };
export type IntentDetail = {
  post: IntentPost;
  comments: IntentComment[];
  total: number;
  page: number;
  size: number;
  canInteract: boolean;
  versions: {
    revision: number;
    title: string;
    body: string;
    targetDate: string | null;
    publishedAt: string;
  }[];
};
export type IntentReport = {
  id: string;
  postId: string;
  kind: IntentKind;
  targetKind: "post" | "comment";
  targetId: string;
  reason: string;
  detail: string;
  reportedText: string;
  status: string;
  revision: number;
  resolution: string | null;
  targetRevision: number;
  hidden: boolean;
};
const id = z.string().uuid();
const kind = z.enum(intentKinds);
export const intentSearchSchema = z.object({
  kind,
  scope: z.enum(["all", "mine", "participated"]).default("all"),
  topic: z.enum(["all", "life", "love", "career", "money", "society"]).default("all"),
  period: z.enum(["all", "future", "past"]).default("all"),
  sort: z.enum(["latest", "popular", "target"]).default("latest"),
  query: z.string().trim().max(80).default(""),
  page: z.number().int().min(1).max(10000).default(1),
  postId: id.optional(),
  write: z.boolean().default(false),
});
// List paging and comment paging both use the existing page parameter. Only
// navigation carries the originating list page; it is never an RPC argument.
const listPageSchema = z.number().int().min(1).max(10000);
const intentNavigationSchema = intentSearchSchema.extend({ listPage: listPageSchema.optional() });
export type IntentSearch = z.infer<typeof intentNavigationSchema>;
export function intentSearch(raw: Record<string, unknown>, current: IntentKind): IntentSearch {
  const listPage = listPageSchema.safeParse(raw.listPage);
  const parsed = intentNavigationSchema.safeParse({
    ...raw,
    kind: current,
    listPage: listPage.success ? listPage.data : undefined,
  });
  return parsed.success ? parsed.data : intentNavigationSchema.parse({ kind: current });
}
export function intentListRequest(search: IntentSearch) {
  return intentSearchSchema.parse(search);
}
export function intentPostSearch(search: IntentSearch, postId: string): IntentSearch {
  return { ...search, postId, write: false, listPage: search.page, page: 1 };
}
export function intentListReturn(search: IntentSearch): IntentSearch {
  return {
    ...search,
    postId: undefined,
    write: false,
    page: search.listPage ?? 1,
    listPage: undefined,
  };
}
export function intentFilterChange(
  search: IntentSearch,
  patch: Partial<IntentSearch>,
): IntentSearch {
  return { ...search, ...patch, page: 1, listPage: undefined };
}
export function intentSavedPostSearch(search: IntentSearch, postId: string): IntentSearch {
  return {
    ...search,
    postId,
    write: false,
    page: 1,
    listPage: search.postId ? search.listPage : undefined,
  };
}
export const intentSaveSchema = z
  .object({
    id: id.nullable(),
    kind,
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(5000),
    topic: z.enum(["life", "love", "career", "money", "society"]),
    visibility: z.enum(["public", "private"]),
    targetDate: z.string().date().nullable(),
    revision: z.number().int().min(0),
    requestId: id,
  })
  .refine((d) =>
    d.kind === "wish" ? d.targetDate === null : d.targetDate !== null && d.visibility === "public",
  );
export const intentPublishSchema = z.object({
  id,
  action: z.enum(["publish", "unpublish", "delete"]),
  revision: z.number().int().min(1),
  requestId: id,
});
export const intentCommentSchema = z
  .object({
    postId: id,
    id: id.nullable(),
    parentId: id.nullable(),
    body: z.string().trim().max(2000),
    delete: z.boolean(),
    revision: z.number().int().min(0),
    requestId: id,
  })
  .refine((d) => d.delete || d.body.length > 0);
export const intentReactionSchema = z.object({
  postId: id,
  targetKind: z.enum(["post", "comment"]),
  targetId: id,
  liked: z.boolean(),
  requestId: id,
});
export type IntentReaction = Omit<z.infer<typeof intentReactionSchema>, "requestId">;
export const intentReportSchema = intentReactionSchema.omit({ liked: true }).extend({
  reason: z.enum(["privacy", "abuse", "spam", "other"]),
  detail: z.string().trim().min(5).max(500),
});
export const intentModerateSchema = z.object({
  id,
  hidden: z.boolean(),
  reason: z.string().trim().min(5).max(500),
  revision: z.number().int().min(1),
  targetRevision: z.number().int().min(1),
  requestId: id,
});
export function intentNotice(message: string) {
  if (message.includes("CONTENT_LOCKED"))
    return "게시한 내용은 바꿀 수 없어요. 새 글로 작성해 주세요.";
  if (message.includes("FUTURE_REQUIRED")) return "전망의 대상 날짜는 내일부터 선택해 주세요.";
  if (message.includes("COUNSELOR_REQUIRED")) return "공개 중인 상담사만 전망을 작성할 수 있어요.";
  if (message.includes("CONFLICT")) return "다른 변경이 있어요. 새로 불러온 뒤 확인해 주세요.";
  if (message.includes("RATE_LIMIT")) return "작성 가능한 횟수를 모두 사용했어요.";
  if (message.includes("UNAVAILABLE"))
    return "지금은 새로 참여할 수 없어요. 내 글은 확인할 수 있어요.";
  if (message.includes("NOT_FOUND") || message.includes("FORBIDDEN"))
    return "이 내용을 볼 수 없거나 변경 권한이 없어요.";
  return "저장하지 못했어요. 입력한 내용을 확인한 뒤 다시 시도해 주세요.";
}

export const intentTitle = (kind: IntentKind) =>
  kind === "prediction" ? "상담사 전망" : "소원 모음";

export const intentReportReasons: Record<string, string> = {
  privacy: "개인정보",
  abuse: "욕설·괴롭힘",
  spam: "광고",
  other: "기타",
};
