import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./intents";
import { callIntentComment, parseIntentCommentInput } from "./intent-comment-feedback";
type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await (client as Rpc).rpc(name, args);
  if (result.error || result.data === null)
    throw new Error(v.intentNotice(result.error?.message ?? ""));
  return result.data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
const listArgs = (d: v.IntentSearch) => ({
  _kind: d.kind,
  _scope: d.scope,
  _topic: d.topic,
  _period: d.period,
  _query: d.query,
  _page: d.page,
  _sort: d.sort,
});
const detail = z.object({
  id: z.string().uuid(),
  page: z.number().int().min(1).max(10000).default(1),
});
const context = z.object({ kind: z.enum(v.intentKinds) });
const commentInput = v.intentCommentSchema.refine((data) =>
  data.id === null ? !data.delete && data.revision === 0 : data.revision >= 1,
);
const commentResult = z.object({ id: z.string().uuid(), revision: z.number().int().positive() });
const commentRead = z.object({
  id: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  // PostgreSQL char_length counts Unicode characters, not JavaScript UTF-16
  // units. Validate the stored body shape without imposing a different read limit.
  body: z.string().min(1),
  revision: z.number().int().positive(),
  createdAt: z.string(),
  canEdit: z.boolean(),
  alias: z.string(),
  reactionCount: z.number().int().nonnegative(),
  liked: z.boolean(),
});
const detailRead = z.object({
  post: z.object({
    id: z.string().uuid(),
    kind: z.enum(v.intentKinds),
    title: z.string(),
    body: z.string(),
    topic: z.enum(["life", "love", "career", "money", "society"]),
    visibility: z.enum(["public", "private"]),
    targetDate: z.string().nullable(),
    revision: z.number().int().positive(),
    hidden: z.boolean(),
    createdAt: z.string(),
    publishedAt: z.string().nullable(),
    firstPublishedAt: z.string().nullable(),
    canEdit: z.boolean(),
    contentLocked: z.boolean(),
    counselorId: z.string().uuid().nullable(),
    alias: z.string(),
    commentCount: z.number().int().nonnegative(),
    reactionCount: z.number().int().nonnegative(),
    liked: z.boolean(),
  }),
  comments: z.array(commentRead).max(20),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1).max(10000),
  size: z.literal(20),
  canInteract: z.boolean(),
  versions: z.array(
    z.object({
      revision: z.number().int().positive(),
      title: z.string(),
      body: z.string(),
      targetDate: z.string().nullable(),
      publishedAt: z.string(),
    }),
  ),
});
export const intentContextFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => context.parse(d))
  .handler(({ data, context }) =>
    call<{ enabled: boolean; canWrite: boolean }>(context.supabase, "intent_context", {
      _kind: data.kind,
    }),
  );
export const intentPublicListFn = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => v.intentSearchSchema.parse(d))
  .handler(async ({ data }) =>
    call<v.IntentPage>(await publicClient(), "intent_list", listArgs(data)),
  );
export const intentListFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.intentSearchSchema.parse(d))
  .handler(({ data, context }) =>
    call<v.IntentPage>(context.supabase, "intent_list", listArgs(data)),
  );
export const intentPublicGetFn = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => detail.parse(d))
  .handler(async ({ data }) =>
    call<v.IntentDetail>(await publicClient(), "intent_get", { _id: data.id, _page: data.page }),
  );
export const intentGetFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => parseIntentCommentInput(detail, d))
  .handler(({ data, context }) =>
    callIntentComment<v.IntentDetail>(
      context.supabase,
      "intent_get",
      { _id: data.id, _page: data.page },
      (value) => {
        const result = detailRead.parse(value);
        if (
          result.post.id !== data.id ||
          result.page !== data.page ||
          result.total !== result.post.commentCount ||
          result.comments.length > result.total ||
          new Set(result.comments.map((comment) => comment.id)).size !== result.comments.length
        )
          throw new Error("Unexpected intent detail");
        return result;
      },
    ),
  );
export const intentSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.intentSaveSchema.parse(d))
  .handler(({ data: d, context }) =>
    call<{ id: string; revision: number }>(context.supabase, "intent_save", {
      _id: d.id,
      _kind: d.kind,
      _title: d.title,
      _body: d.body,
      _topic: d.topic,
      _visibility: d.visibility,
      _target_date: d.targetDate,
      _expected_revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const intentPublishFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.intentPublishSchema.parse(d))
  .handler(({ data: d, context }) =>
    call<{ id: string; revision: number }>(context.supabase, "intent_publish", {
      _id: d.id,
      _action: d.action,
      _expected_revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const intentCommentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => parseIntentCommentInput(commentInput, d))
  .handler(({ data: d, context }) =>
    callIntentComment(
      context.supabase,
      "intent_comment",
      {
        _post_id: d.postId,
        _id: d.id,
        _parent_id: d.parentId,
        _body: d.body,
        _delete: d.delete,
        _expected_revision: d.revision,
        _request_id: d.requestId,
      },
      (value) => {
        const result = commentResult.parse(value);
        if ((d.id !== null && result.id !== d.id) || result.revision !== d.revision + 1)
          throw new Error("Unexpected comment receipt");
        return result;
      },
    ),
  );
export const intentReactFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    v.intentReactionSchema.extend({ expectedActorId: z.string().uuid().optional() }).parse(d),
  )
  .handler(({ data: d, context }) => {
    if (d.expectedActorId && d.expectedActorId !== context.userId)
      throw new Error("계정이 변경되었습니다. 다시 확인해 주세요.");
    return call<{ liked: boolean }>(context.supabase, "intent_react", {
      _post_id: d.postId,
      _target_kind: d.targetKind,
      _target_id: d.targetId,
      _liked: d.liked,
      _request_id: d.requestId,
    });
  });
export const intentReportFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.intentReportSchema.parse(d))
  .handler(({ data: d, context }) =>
    call<{ id: string; duplicate: boolean }>(context.supabase, "intent_report", {
      _post_id: d.postId,
      _target_kind: d.targetKind,
      _target_id: d.targetId,
      _reason: d.reason,
      _detail: d.detail,
      _request_id: d.requestId,
    }),
  );
export const intentReportsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ page: z.number().int().min(1).max(10000) }).parse(d))
  .handler(({ data, context }) =>
    call<{ items: v.IntentReport[]; total: number; page: number; size: number }>(
      context.supabase,
      "intent_reports",
      { _page: data.page },
    ),
  );
export const intentModerateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.intentModerateSchema.parse(d))
  .handler(({ data: d, context }) =>
    call<{ hidden: boolean }>(context.supabase, "intent_moderate", {
      _id: d.id,
      _hidden: d.hidden,
      _reason: d.reason,
      _expected_revision: d.revision,
      _target_revision: d.targetRevision,
      _request_id: d.requestId,
    }),
  );
