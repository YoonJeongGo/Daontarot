import { z } from "zod";
export const questionCommentsSchema = z
  .object({ questionId: z.string().uuid(), page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export const questionCommentSaveSchema = z
  .object({
    questionId: z.string().uuid(),
    commentId: z.string().uuid().nullable(),
    parentId: z.string().uuid().nullable(),
    body: z.string().trim().max(2000),
    revision: z.number().int().min(0),
    delete: z.boolean(),
    requestId: z.string().uuid(),
  })
  .strict()
  .refine((value) => value.delete || value.body.length > 0);
export const questionCommentReactionSchema = z
  .object({
    questionId: z.string().uuid(),
    commentId: z.string().uuid(),
    liked: z.boolean(),
    requestId: z.string().uuid(),
  })
  .strict();
export type QuestionComment = {
  id: string;
  parentId: string | null;
  parentAlias: string | null;
  alias: string;
  body: string;
  revision: number;
  createdAt: string;
  isOwner: boolean;
  reactionCount: number;
  liked: boolean;
};
export type QuestionComments = {
  items: QuestionComment[];
  total: number;
  page: number;
  size: number;
  canWrite: boolean;
  closed: boolean;
};
