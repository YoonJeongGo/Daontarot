import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./counselor-subscriptions";
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await (
    client as {
      rpc(
        name: string,
        args: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (result.error || result.data == null)
    throw new Error(v.alertError(result.error?.message ?? ""));
  return result.data as T;
}
export const subscriptionListFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.subscriptionListSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; items: v.CounselorSubscription[]; events: v.CounselorAlert[] }>(
      context.supabase,
      "counselor_subscription_list",
      { _counselor_id: data.counselorId },
    ),
  );
export const subscriptionSetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.subscriptionSetSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string }>(context.supabase, "counselor_subscription_set", {
      _counselor_id: data.counselorId,
      _kind: data.kind,
      _active: data.active,
      _revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const alertManagementFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) =>
    call<v.AlertManagement>(context.supabase, "counselor_alert_management"),
  );
export const alertSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.alertSaveSchema.parse(i))
  .handler(({ context, data }) =>
    call<v.CounselorAlert>(context.supabase, "counselor_alert_save", {
      _id: data.id,
      _counselor_id: data.counselorId,
      _kind: data.kind,
      _title: data.title,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
      _is_test: data.isTest,
      _revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const alertPublishFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.alertPublishSchema.parse(i))
  .handler(({ context, data }) =>
    call<v.CounselorAlert>(context.supabase, "counselor_alert_publish", {
      _id: data.id,
      _publish: data.publish,
      _revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const alertGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.alertIdSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; event: v.CounselorAlert }>(context.supabase, "counselor_alert_get", {
      _id: data.id,
    }),
  );
export const alertAuditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.alertIdSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; items: { action: string; revision: number; createdAt: string }[] }>(
      context.supabase,
      "counselor_alert_audit",
      { _id: data.id },
    ),
  );
