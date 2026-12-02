import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./event-invites";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || data == null) throw Error(v.inviteError(error?.message ?? ""));
  return data as T;
}
export const eventInviteVisitFn = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteVisitSchema, raw))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return call<v.InviteVisit>(await publicSupabase(), "event_invite_visit", {
      _event_id: data.eventId,
      _code: data.code,
      _visit_id: data.visitId,
    });
  });
export const eventInviteDashboardFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteDashboardSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteDashboard>(context.supabase, "event_invite_dashboard", {
      _event_id: data.eventId,
      _code: data.code,
    }),
  );
export const eventInviteIssueFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteIssueSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteDashboard>(context.supabase, "event_invite_issue", {
      _event_id: data.eventId,
      _request_id: data.requestId,
    }),
  );
export const eventInviteLoginFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteLoginSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteDashboard>(context.supabase, "event_invite_observe_login", {
      _event_id: data.eventId,
      _code: data.code,
      _visit_id: data.visitId,
      _request_id: data.requestId,
    }),
  );
export const eventInviteJoinFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteJoinSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteDashboard>(context.supabase, "event_invite_join", {
      _event_id: data.eventId,
      _code: data.code,
      _rule_version: data.ruleVersion,
      _publication_revision: data.publicationRevision,
      _request_id: data.requestId,
    }),
  );
const changeArgs = (
  data: { id: string; revision: number; reason: string; requestId: string },
  admin: boolean,
) => ({
  _id: data.id,
  _expected_revision: data.revision,
  _reason: data.reason,
  _request_id: data.requestId,
  _admin: admin,
});
export const eventInviteCancelFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteChangeSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteParticipation>(context.supabase, "event_invite_cancel", changeArgs(data, false)),
  );
export const eventInviteRevokeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteChangeSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteCode>(context.supabase, "event_invite_revoke", changeArgs(data, false)),
  );
export const eventInviteAdminFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteAdminSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteAdmin>(context.supabase, "event_invite_admin", {
      _event_id: data.eventId,
      _page: data.page,
    }),
  );
export const eventInviteAdminCancelFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteChangeSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteParticipation>(context.supabase, "event_invite_cancel", changeArgs(data, true)),
  );
export const eventInviteAdminRevokeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.inviteValidate(v.inviteChangeSchema, raw))
  .handler(({ data, context }) =>
    call<v.InviteCode>(context.supabase, "event_invite_revoke", changeArgs(data, true)),
  );
