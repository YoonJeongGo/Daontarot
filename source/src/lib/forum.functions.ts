import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./forum";
import { forumRpcNotice } from "./forum-feedback";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || data === null) throw new Error(forumRpcNotice(error?.message ?? ""));
  return data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
const listArgs = (d: v.ForumSearch) => ({
  _board: d.board,
  _topic: d.topic,
  _specialty: d.specialty,
  _sort: d.sort,
  _query: d.query,
  _page: d.page,
  _scope: d.scope,
});
export const listForumFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.forumListSchema.parse(raw))
  .handler(async ({ data }) =>
    call<v.ForumPage>(await publicClient(), "forum_list_posts", listArgs(data)),
  );
export const listSignedForumFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumListSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.ForumPage>(context.supabase, "forum_list_posts", listArgs(data)),
  );
export const getForumFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.forumDetailSchema.parse(raw))
  .handler(async ({ data }) =>
    call<v.ForumDetail>(await publicClient(), "forum_get_post", {
      _post_id: data.postId,
      _page: data.page,
    }),
  );
export const getSignedForumFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumDetailSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.ForumDetail>(context.supabase, "forum_get_post", {
      _post_id: data.postId,
      _page: data.page,
    }),
  );
export const recordForumViewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumDetailSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ viewCount: number }>(context.supabase, "forum_record_view", { _post_id: data.postId }),
  );
export const getOwnForumFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumDetailSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.ForumDetail>(context.supabase, "forum_get_post", {
      _post_id: data.postId,
      _page: data.page,
      _manage: true,
    }),
  );
export const saveForumFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumSaveSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<v.ForumPost>(context.supabase, "forum_save_post", {
      _post_id: d.postId,
      _board: d.board,
      _topic: d.topic,
      _specialty: d.specialty,
      _title: d.title,
      _body: d.body,
      _expected_revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const publishForumFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumPublicationSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ postId: string; action: string; revision: number }>(
      context.supabase,
      "forum_set_publication",
      {
        _post_id: d.postId,
        _action: d.action,
        _expected_revision: d.revision,
        _request_id: d.requestId,
      },
    ),
  );
export const saveForumCommentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumCommentSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ commentId: string; revision: number }>(context.supabase, "forum_save_comment", {
      _post_id: d.postId,
      _comment_id: d.commentId,
      _parent_id: d.parentId,
      _body: d.body,
      _expected_revision: d.revision,
      _delete: d.delete,
      _request_id: d.requestId,
    }),
  );
export const reactToForumFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumReactionSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ liked: boolean }>(context.supabase, "forum_set_reaction", {
      _post_id: d.postId,
      _target_kind: d.targetKind,
      _target_id: d.targetId,
      _liked: d.liked,
      _request_id: d.requestId,
    }),
  );
export const reportForumFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumReportSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ received: boolean }>(context.supabase, "forum_report", {
      _post_id: d.postId,
      _target_kind: d.targetKind,
      _target_id: d.targetId,
      _reason: d.reason,
      _detail: d.detail,
      _request_id: d.requestId,
    }),
  );
export const listForumReportsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumPageSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.ForumReports>(context.supabase, "forum_list_reports", {
      _page: data.page,
      _status: data.status,
    }),
  );
export const moderateForumFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.forumModerationSchema.parse(raw))
  .handler(({ data: d, context }) =>
    call<{ hidden: boolean }>(context.supabase, "forum_moderate", {
      _report_id: d.reportId,
      _hidden: d.hidden,
      _note: d.note,
      _expected_revision: d.revision,
      _target_revision: d.targetRevision,
      _request_id: d.requestId,
    }),
  );
