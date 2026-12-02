import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./news";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await (client as Rpc).rpc(name, args);
  if (result.error || result.data === null) {
    const code = result.error?.message ?? "";
    throw new Error(
      /CONFLICT/.test(code)
        ? "다른 변경이 먼저 저장되었습니다. 최신 내용을 불러와 확인해 주세요."
        : /RATE_LIMIT/.test(code)
          ? "요청이 많습니다. 잠시 후 다시 시도해 주세요."
          : "소식을 처리하지 못했습니다. 입력·접근 권한·게시 상태를 확인해 주세요.",
    );
  }
  return result.data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
const listArgs = (
  data: { query: string; page: number; counselorId: string | null },
  manage: boolean,
) => ({ _query: data.query, _page: data.page, _counselor_id: data.counselorId, _manage: manage });
export const listNewsFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.newsPageSchema.parse(raw))
  .handler(async ({ data }) =>
    call<v.NewsPage>(await publicClient(), "news_list_posts", listArgs(data, false)),
  );
export const listOwnNewsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsPageSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.NewsPage>(context.supabase, "news_list_posts", listArgs(data, true)),
  );
export const getNewsFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.newsDetailSchema.parse(raw))
  .handler(async ({ data }) =>
    call<v.NewsDetail>(await publicClient(), "news_get_post", {
      _post_id: data.postId,
      _page: data.page,
    }),
  );
export const getSignedNewsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsDetailSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.NewsDetail>(context.supabase, "news_get_post", {
      _post_id: data.postId,
      _page: data.page,
    }),
  );
export const getOwnNewsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsDetailSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.NewsDetail>(context.supabase, "news_get_post", {
      _post_id: data.postId,
      _page: data.page,
      _manage: true,
    }),
  );
export const saveNewsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsSaveSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.NewsPost>(context.supabase, "news_save_post", {
      _post_id: data.postId,
      _counselor_id: data.counselorId,
      _title: data.title,
      _body: data.body,
      _expected_revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const publishNewsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsPublicationSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ postId: string; action: string }>(context.supabase, "news_set_publication", {
      _post_id: data.postId,
      _action: data.action,
      _expected_revision: data.revision,
      _publication_revision: data.publicationRevision,
      _request_id: data.requestId,
    }),
  );
export const saveNewsCommentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsCommentSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ commentId: string; revision: number }>(context.supabase, "news_save_comment", {
      _post_id: data.postId,
      _comment_id: data.commentId,
      _body: data.body,
      _expected_revision: data.revision,
      _delete: data.delete,
      _request_id: data.requestId,
    }),
  );
export const saveNewsReplyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsReplySchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ commentId: string; revision: number }>(context.supabase, "news_save_reply", {
      _post_id: data.postId,
      _parent_id: data.parentId,
      _comment_id: data.commentId,
      _body: data.body,
      _expected_revision: data.revision,
      _delete: data.delete,
      _request_id: data.requestId,
    }),
  );
export const reactToNewsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsReactionSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ liked: boolean }>(context.supabase, "news_set_reaction", {
      _post_id: data.postId,
      _target_kind: data.targetKind,
      _target_id: data.targetId,
      _liked: data.liked,
    }),
  );
export const reportNewsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsReportSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ received: boolean }>(context.supabase, "news_report", {
      _post_id: data.postId,
      _target_kind: data.targetKind,
      _target_id: data.targetId,
      _reason: data.reason,
      _detail: data.detail,
      _request_id: data.requestId,
    }),
  );
export const listNewsReportsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsPageSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.NewsReports>(context.supabase, "news_list_reports", { _page: data.page }),
  );
export const moderateNewsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.newsModerationSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ hidden: boolean }>(context.supabase, "news_moderate", {
      _report_id: data.reportId,
      _hidden: data.hidden,
      _note: data.note,
      _expected_revision: data.revision,
      _target_revision: data.targetRevision,
      _request_id: data.requestId,
    }),
  );
