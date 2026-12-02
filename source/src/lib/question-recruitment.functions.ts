import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./question-recruitment";
type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || data === null) throw new Error(v.qwrNotice(error?.message ?? ""));
  return data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
const listArgs = (d: v.QwrFilters) => ({
  _scope: d.scope,
  _kind: d.kind,
  _status: d.status,
  _sort: d.sort,
  _page: d.page,
});
export const qwrListFn = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => v.qwrListSchema.parse(d))
  .handler(async ({ data }) => call<v.QwrList>(await publicClient(), "qwr_list", listArgs(data)));
export const qwrSignedListFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrListSchema.parse(d))
  .handler(async ({ context, data }) => {
    await call(context.supabase, "qwr_refresh", { _id: null });
    return call<v.QwrList>(context.supabase, "qwr_list", listArgs(data));
  });
export const qwrGetFn = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => v.qwrIdSchema.parse(d))
  .handler(async ({ data }) =>
    call<v.QwrResult>(await publicClient(), "qwr_get", { _id: data.id }),
  );
export const qwrSignedGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrIdSchema.parse(d))
  .handler(async ({ context, data }) => {
    await call(context.supabase, "qwr_refresh", { _id: data.id });
    return call<v.QwrResult>(context.supabase, "qwr_get", { _id: data.id });
  });
export const qwrOptionsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) => call<v.QwrOptions>(context.supabase, "qwr_options"));
export const qwrCreateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrCreateSchema.parse(d))
  .handler(({ context, data: d }) =>
    call<v.QwrResult>(context.supabase, "qwr_create", {
      _ticket_id: d.ticketId,
      _title: d.title,
      _body: d.body,
      _kind: d.kind,
      _options: d.options,
      _request_id: d.requestId,
    }),
  );
export const qwrActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrActionSchema.parse(d))
  .handler(({ context, data: d }) =>
    call<v.QwrResult>(context.supabase, "qwr_action", {
      _id: d.id,
      _action: d.action,
      _expected_revision: d.expectedRevision,
      _counselor_id: d.counselorId,
      _body: d.body,
      _choice: d.choice,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const qwrEditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrEditSchema.parse(d))
  .handler(({ context, data: d }) =>
    call<v.QwrResult>(context.supabase, "qwr_edit", {
      _id: d.id,
      _title: d.title,
      _body: d.body,
      _options: d.options,
      _expected_revision: d.expectedRevision,
      _request_id: d.requestId,
    }),
  );
export const qwrPolicyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrPolicySchema.parse(d))
  .handler(({ context, data: d }) =>
    call<{ id: string }>(context.supabase, "qwr_admin_policy", {
      _title: d.title,
      _deadline_minutes: d.deadlineMinutes,
      _target_count: d.targetCount,
      _request_id: d.requestId,
    }),
  );
export const qwrAdminListFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwrListSchema.pick({ page: true }).parse(d))
  .handler(({ context, data }) =>
    call<v.QwrAdmin>(context.supabase, "qwr_admin_list", { _page: data.page }),
  );
