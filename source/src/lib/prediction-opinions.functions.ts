import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./prediction-opinions";

type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await (client as Rpc).rpc(name, args);
  if (result.error || result.data === null)
    throw new Error(v.opinionNotice(result.error?.message ?? ""));
  return result.data as T;
}
export const opinionPublicGetFn = createServerFn({ method: "GET" })
  .inputValidator((data: unknown) => v.opinionGetSchema.parse(data))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return call<v.PredictionOpinions>(await publicSupabase(), "intent_opinion_get", {
      _post_id: data.postId,
    });
  });
export const opinionGetFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => v.opinionGetSchema.parse(data))
  .handler(({ data, context }) =>
    call<v.PredictionOpinions>(context.supabase, "intent_opinion_get", { _post_id: data.postId }),
  );
export const opinionSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => v.opinionSaveSchema.parse(data))
  .handler(({ data, context }) =>
    call<{ id: string; revision: number; cancelled: boolean }>(
      context.supabase,
      "intent_opinion_save",
      {
        _post_id: data.postId,
        _choice: data.choice,
        _cancel: data.cancel,
        _options_version: data.optionsVersion,
        _expected_revision: data.revision,
        _request_id: data.requestId,
      },
    ),
  );
export const opinionAdminListFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z.object({ page: z.number().int().min(1).max(10000) }).parse(data),
  )
  .handler(({ data, context }) =>
    call<{ items: v.OpinionAdminRow[]; total: number; page: number; size: number }>(
      context.supabase,
      "intent_opinion_admin_list",
      { _page: data.page },
    ),
  );
export const opinionAuditFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(({ data, context }) =>
    call<{ items: v.OpinionAuditRow[] }>(context.supabase, "intent_opinion_audit", {
      _id: data.id,
    }),
  );
export const opinionModerateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => v.opinionModerateSchema.parse(data))
  .handler(({ data, context }) =>
    call<{ id: string; revision: number; hidden: boolean }>(
      context.supabase,
      "intent_opinion_moderate",
      {
        _id: data.id,
        _hidden: data.hidden,
        _reason: data.reason,
        _expected_revision: data.revision,
        _request_id: data.requestId,
      },
    ),
  );
