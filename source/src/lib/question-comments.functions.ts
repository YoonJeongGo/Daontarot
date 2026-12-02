import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { questionError } from "./questions";
import {
  questionCommentsSchema,
  questionCommentSaveSchema,
  questionCommentReactionSchema,
  type QuestionComments,
} from "./question-comments";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const response = await (client as Rpc).rpc(name, args);
  if (response.error || response.data == null)
    throw new Error(questionError(response.error?.message ?? ""));
  return response.data as T;
}
export const getQuestionCommentsFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => questionCommentsSchema.parse(raw))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return call<QuestionComments>(await publicSupabase(), "qna_comments", {
      _question_id: data.questionId,
      _page: data.page,
    });
  });
export const getSignedQuestionCommentsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => questionCommentsSchema.parse(raw))
  .handler(({ data, context }) =>
    call<QuestionComments>(context.supabase, "qna_comments", {
      _question_id: data.questionId,
      _page: data.page,
    }),
  );
export const saveQuestionCommentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => questionCommentSaveSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ commentId: string; revision: number }>(context.supabase, "qna_save_comment", {
      _question_id: data.questionId,
      _comment_id: data.commentId,
      _parent_id: data.parentId,
      _body: data.body,
      _revision: data.revision,
      _delete: data.delete,
      _request_id: data.requestId,
    }),
  );
export const reactQuestionCommentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => questionCommentReactionSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ liked: boolean; reactionCount: number }>(context.supabase, "qna_react_comment", {
      _question_id: data.questionId,
      _comment_id: data.commentId,
      _liked: data.liked,
      _request_id: data.requestId,
    }),
  );
