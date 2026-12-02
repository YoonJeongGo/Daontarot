import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./question-workflows";
type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || !data) throw new Error(v.qwfNotice(error?.message ?? ""));
  return data as T;
}
// POST because this explicit refresh reconciles the authenticated participant's expired requests.
export const qwfDashboardFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfPageSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.QwfDashboard>(context.supabase, "qwf_dashboard", { _page: data.page }),
  );
export const qwfCreateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfCreateSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.QwfResult>(context.supabase, "qwf_create", {
      _ticket_id: data.ticketId,
      _counselor_id: data.counselorId,
      _title: data.title,
      _body: data.body,
      _kind: data.kind,
      _options: data.options,
      _request_id: data.requestId,
    }),
  );
export const qwfActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfActionSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.QwfResult>(context.supabase, "qwf_action", {
      _id: data.id,
      _action: data.action,
      _expected_revision: data.expectedRevision,
      _body: data.body,
      _choice: data.choice,
      _reason: data.reason,
      _request_id: data.requestId,
    }),
  );
export const qwfAdminDashboardFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfPageSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.QwfAdminDashboard>(context.supabase, "qwf_admin_dashboard", { _page: data.page }),
  );
export const qwfPolicyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfPolicySchema.parse(d))
  .handler(({ context, data }) =>
    call<{ id: string }>(context.supabase, "qwf_admin_policy", {
      _title: data.title,
      _deadline_minutes: data.deadlineMinutes,
      _request_id: data.requestId,
    }),
  );
export const qwfIssueFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfIssueSchema.parse(d))
  .handler(({ context, data }) =>
    call<{ id: string }>(context.supabase, "qwf_admin_issue", {
      _owner_id: data.ownerId,
      _policy_id: data.policyId,
      _request_id: data.requestId,
    }),
  );
export const qwfInspectFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.qwfInspectSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.QwfResult>(context.supabase, "qwf_admin_inspect", {
      _id: data.id,
      _reason: data.reason,
      _request_id: data.requestId,
    }),
  );
