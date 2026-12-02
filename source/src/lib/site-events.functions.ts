import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./site-events";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || data == null) throw Error(v.eventError(error?.message ?? ""));
  return data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
export const siteEventListFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.eventValidate(v.eventListSchema, raw))
  .handler(async ({ data }) =>
    call<v.EventPage>(await publicClient(), "site_event_list", {
      _phase: data.phase,
      _query: data.query,
      _page: data.page,
      _admin: false,
    }),
  );
export const siteEventGetFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.eventValidate(v.eventIdSchema, raw))
  .handler(async ({ data }) =>
    call<v.EventDetail>(await publicClient(), "site_event_get", { _id: data.id, _admin: false }),
  );
export const siteEventAdminListFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.eventValidate(v.eventListSchema, raw))
  .handler(({ data, context }) =>
    call<v.EventPage>(context.supabase, "site_event_list", {
      _phase: data.phase,
      _query: data.query,
      _page: data.page,
      _admin: true,
    }),
  );
export const siteEventAdminGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.eventValidate(v.eventIdSchema, raw))
  .handler(({ data, context }) =>
    call<v.EventDetail>(context.supabase, "site_event_get", { _id: data.id, _admin: true }),
  );
export const siteEventSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.eventValidate(v.eventSaveSchema, raw))
  .handler(({ data: d, context }) =>
    call<v.EventMutation>(context.supabase, "site_event_save", {
      _id: d.id,
      _title: d.title,
      _summary: d.summary,
      _body: d.body,
      _terms: d.terms,
      _image_key: d.imageKey,
      _starts_at: d.startsAt,
      _ends_at: d.endsAt,
      _expected_revision: d.revision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const siteEventPublishFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.eventValidate(v.eventPublishSchema, raw))
  .handler(({ data: d, context }) =>
    call<v.EventMutation>(context.supabase, "site_event_publish", {
      _id: d.id,
      _publish: d.publish,
      _expected_revision: d.revision,
      _expected_publication_revision: d.publicationRevision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
