import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  REVIEW_CONCERNS,
  REVIEW_STYLES,
  type ReviewExtensionEditor,
  type ReviewExtensions,
} from "./review-extensions.types";
import type { ReviewPage } from "./community-types";

const base = z.object({ reviewId: z.string().uuid() });
const revision = base.extend({ expectedRevision: z.number().int().min(0) });
export const reviewQuery = z.object({
  tarotistId: z.string().uuid(),
  sort: z.enum(["latest", "highest", "lowest", "helpful", "followup"]).default("latest"),
  page: z.number().int().min(1).max(10000).default(1),
  concern: z.enum(["", ...REVIEW_CONCERNS]).default(""),
  style: z.enum(["", ...REVIEW_STYLES]).default(""),
  followupOnly: z.boolean().default(false),
});
type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};
async function invoke<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await (client as RpcClient).rpc(name, args);
  if (
    result.error ||
    result.data == null ||
    typeof result.data !== "object" ||
    Array.isArray(result.data)
  )
    throw new Error("후기 정보를 처리하지 못했습니다. 최신 상태와 권한을 확인해주세요.");
  return result.data as T;
}
export function reviewQueryArgs(data: z.infer<typeof reviewQuery>) {
  return {
    _tarotist_id: data.tarotistId,
    _sort: data.sort,
    _page: data.page,
    _size: 10,
    _concern: data.concern,
    _style: data.style,
    _followup_only: data.followupOnly,
  };
}
export const getAuthenticatedReviewPageFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => reviewQuery.parse(input))
  .handler(({ data, context }) =>
    invoke<ReviewPage>(context.supabase, "list_tarotist_review_extensions", reviewQueryArgs(data)),
  );
export const getReviewExtensionsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => base.parse(input))
  .handler(({ data, context }) =>
    invoke<ReviewExtensionEditor>(context.supabase, "get_review_extensions", {
      _review_id: data.reviewId,
    }),
  );
export const saveReviewMetadataFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    revision
      .extend({
        concernTags: z.array(z.enum(REVIEW_CONCERNS)).max(3),
        styleTags: z.array(z.enum(REVIEW_STYLES)).max(3),
      })
      .parse(input),
  )
  .handler(({ data, context }) =>
    invoke<ReviewExtensionEditor>(context.supabase, "save_review_metadata", {
      _review_id: data.reviewId,
      _concern_tags: data.concernTags,
      _style_tags: data.styleTags,
      _expected_revision: data.expectedRevision,
    }),
  );
export const saveReviewFollowupFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    revision.extend({ body: z.string().trim().min(1).max(1000) }).parse(input),
  )
  .handler(({ data, context }) =>
    invoke<ReviewExtensionEditor>(context.supabase, "save_review_followup", {
      _review_id: data.reviewId,
      _body: data.body,
      _expected_revision: data.expectedRevision,
    }),
  );
export const deleteReviewFollowupFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => revision.parse(input))
  .handler(({ data, context }) =>
    invoke<{ deleted: boolean; revision: number }>(context.supabase, "delete_review_followup", {
      _review_id: data.reviewId,
      _expected_revision: data.expectedRevision,
    }),
  );
export const setReviewHelpfulFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => base.extend({ helpful: z.boolean() }).parse(input))
  .handler(({ data, context }) =>
    invoke<ReviewExtensions>(context.supabase, "set_review_helpful", {
      _review_id: data.reviewId,
      _helpful: data.helpful,
    }),
  );
