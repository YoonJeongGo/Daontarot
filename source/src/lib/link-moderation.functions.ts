import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./link-moderation";

type CallerRpc = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};
async function call<T>(
  client: unknown,
  actorId: string,
  name: string,
  args: Record<string, unknown>,
  parse: (raw: unknown) => T & { actorId: string },
): Promise<T & { actorId: string }> {
  setResponseHeader("Cache-Control", "private, no-store");
  setResponseHeader("Vary", "Authorization");
  let response: { data: unknown; error: unknown };
  try {
    response = await (client as CallerRpc).rpc(name, args);
  } catch {
    throw Error(v.linkModerationNotices.unknown);
  }
  if (!response || typeof response !== "object") throw Error(v.linkModerationNotices.unknown);
  if (response.error) throw Error(v.linkModerationRpcNotice(response.error));
  try {
    const parsed = parse(response.data);
    if (parsed.actorId !== actorId) throw Error();
    return parsed;
  } catch {
    throw Error(v.linkModerationNotices.unknown);
  }
}
export const linkReportFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.linkReportInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_link_report",
      {
        _link_id: data.linkId,
        _expected_revision: data.linkRevision,
        _reason: data.reason,
        _detail: data.detail,
        _request_id: data.requestId,
      },
      (raw) => {
        const ack = v.linkReportAckSchema.parse(raw);
        if (ack.linkId !== data.linkId || ack.linkRevision !== data.linkRevision) throw Error();
        return ack;
      },
    ),
  );
export const linkMyReportsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.linkMyReportsInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_link_my_reports",
      { _counselor_id: data.counselorId, _link_id: data.linkId, _page: data.page },
      (raw) => {
        const result = v.linkMyReportsResultSchema.parse(raw);
        if (
          result.page !== data.page ||
          result.items.some(
            (item) =>
              item.counselorId !== data.counselorId ||
              (data.linkId !== null && item.linkId !== data.linkId),
          )
        )
          throw Error();
        return result;
      },
    ),
  );
export const linkReportsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.linkReportsInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_link_reports",
      {
        _status: data.status,
        _counselor_id: data.counselorId,
        _query: data.query,
        _page: data.page,
      },
      (raw) => {
        const result = v.linkReportsResultSchema.parse(raw);
        if (
          result.page !== data.page ||
          result.items.some(
            (item) =>
              (data.counselorId !== null && item.counselorId !== data.counselorId) ||
              (data.status !== "all" && item.status !== data.status),
          )
        )
          throw Error();
        return result;
      },
    ),
  );
export const linkReportGetFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.linkReportGetInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_link_report_get",
      { _report_id: data.reportId, _audit_page: data.auditPage },
      (raw) => {
        const result = v.linkReportGetResultSchema.parse(raw);
        if (result.item.id !== data.reportId || result.auditPage !== data.auditPage) throw Error();
        return result;
      },
    ),
  );
export const linkModerateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.linkModerateInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_link_moderate",
      {
        _report_id: data.reportId,
        _expected_report_revision: data.reportRevision,
        _expected_link_revision: data.linkRevision,
        _expected_moderation_revision: data.moderationRevision,
        _action: data.action,
        _reason: data.reason,
        _confirmed: data.confirmed,
        _request_id: data.requestId,
      },
      (raw) => {
        const ack = v.linkModerateAckSchema.parse(raw);
        if (
          ack.reportId !== data.reportId ||
          ack.action !== data.action ||
          ack.linkRevision !== data.linkRevision ||
          ack.reportRevision <= data.reportRevision ||
          ack.moderationRevision < data.moderationRevision
        )
          throw Error();
        return ack;
      },
    ),
  );
export const hiddenLinksFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.hiddenLinksInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_hidden_links",
      { _counselor_id: data.counselorId, _query: data.query, _page: data.page },
      (raw) => {
        const result = v.hiddenLinksResultSchema.parse(raw);
        if (
          result.page !== data.page ||
          result.items.some(
            (item) => data.counselorId !== null && item.counselorId !== data.counselorId,
          )
        )
          throw Error();
        return result;
      },
    ),
  );
export const linkRestoreFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.parseLinkModerationInput(v.linkRestoreInputSchema, raw))
  .handler(({ context, data }) =>
    call(
      context.supabase,
      context.userId,
      "catalog_link_restore",
      {
        _link_id: data.linkId,
        _expected_revision: data.linkRevision,
        _expected_moderation_revision: data.moderationRevision,
        _reason: data.reason,
        _confirmed: data.confirmed,
        _request_id: data.requestId,
      },
      (raw) => {
        const ack = v.linkRestoreAckSchema.parse(raw);
        if (
          ack.linkId !== data.linkId ||
          ack.linkRevision !== data.linkRevision ||
          ack.moderationRevision <= data.moderationRevision
        )
          throw Error();
        return ack;
      },
    ),
  );
