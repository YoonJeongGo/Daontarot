import { z } from "zod";
export const newsPageSchema = z
  .object({
    query: z.string().trim().max(80).default(""),
    page: z.number().int().min(1).max(10000).default(1),
    counselorId: z.string().uuid().nullable().default(null),
  })
  .strict();
export const newsDetailSchema = z
  .object({ postId: z.string().uuid(), page: z.number().int().min(1).max(10000).default(1) })
  .strict();
const request = z.string().uuid();
export const newsSaveSchema = z
  .object({
    postId: z.string().uuid().nullable(),
    counselorId: z.string().uuid(),
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(10000),
    revision: z.number().int().min(0),
    requestId: request,
  })
  .strict();
export const newsPublicationSchema = z
  .object({
    postId: z.string().uuid(),
    action: z.enum(["publish", "unpublish", "delete"]),
    revision: z.number().int().min(1),
    publicationRevision: z.number().int().min(0),
    requestId: request,
  })
  .strict();
export const newsCommentSchema = z
  .object({
    postId: z.string().uuid(),
    commentId: z.string().uuid().nullable(),
    body: z.string().trim().max(2000),
    revision: z.number().int().min(0),
    delete: z.boolean(),
    requestId: request,
  })
  .strict()
  .refine((v) => v.delete || v.body.length > 0);
export const newsReplySchema = newsCommentSchema.safeExtend({ parentId: z.string().uuid() });
export const newsReactionSchema = z
  .object({
    postId: z.string().uuid(),
    targetKind: z.enum(["post", "comment"]),
    targetId: z.string().uuid(),
    liked: z.boolean(),
  })
  .strict();
export const newsReportSchema = newsReactionSchema.omit({ liked: true }).extend({
  reason: z.enum(["privacy", "abuse", "spam", "other"]),
  detail: z.string().trim().min(5).max(500),
  requestId: request,
});
export const newsModerationSchema = z
  .object({
    reportId: z.string().uuid(),
    hidden: z.boolean(),
    note: z.string().trim().min(5).max(500),
    revision: z.number().int().min(1),
    targetRevision: z.number().int().min(0),
    requestId: request,
  })
  .strict();
export type NewsPost = {
  id: string;
  counselorId: string;
  counselorName: string;
  title: string;
  body: string;
  createdAt: string;
  publishedAt: string | null;
  reactionCount: number;
  commentCount: number;
  liked: boolean;
  revision?: number;
  publicationRevision?: number;
  hidden?: boolean;
  published?: boolean;
};
export type NewsComment = {
  id: string;
  parentId?: string | null;
  parentAlias?: string | null;
  body: string;
  alias: string;
  createdAt: string;
  revision: number;
  canEdit: boolean;
  hidden: boolean;
  reactionCount: number;
  liked: boolean;
};
export type NewsPage = { items: NewsPost[]; total: number; page: number; size: number };
export type NewsDetail = { post: NewsPost; comments: NewsComment[]; page: number; size: number };
export type NewsReport = {
  id: string;
  postId: string;
  targetKind: "post" | "comment";
  targetId: string;
  reason: string;
  detail: string;
  status: string;
  revision: number;
  resolution: string | null;
  targetText: string;
  reportedText: string;
  targetRevision: number;
  hidden: boolean;
  deleted: boolean;
};
export type NewsReports = { items: NewsReport[]; total: number; page: number; size: number };
