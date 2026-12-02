import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./videos";
type Rpc = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || data === null) throw Error(v.videoError(error?.message ?? ""));
  return data as T;
}
async function publicClient() {
  const { publicSupabase } = await import("@/server/public-supabase");
  return publicSupabase();
}
export const videoListFn = createServerFn({ method: "GET" }).handler(async () =>
  call<{ items: v.VideoItem[] }>(await publicClient(), "video_list"),
);
export const videoGetFn = createServerFn({ method: "GET" })
  .inputValidator((x: unknown) => v.videoIdSchema.parse(x))
  .handler(async ({ data }) =>
    call<v.VideoItem>(await publicClient(), "video_get", { _id: data.id }),
  );
export const videoAdminListFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) =>
    call<{ items: v.VideoManaged[] }>(context.supabase, "video_list", { _manage: true }),
  );
export const videoSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.videoSaveSchema.parse(x))
  .handler(({ context, data: d }) =>
    call<v.VideoManaged>(context.supabase, "video_save", {
      _id: d.id,
      _title: d.title,
      _introduction: d.introduction,
      _asset_key: d.assetKey,
      _rights_confirmed: d.rightsConfirmed,
      _expected_revision: d.revision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const videoPublishFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.videoPublishSchema.parse(x))
  .handler(({ context, data: d }) =>
    call<v.VideoManaged>(context.supabase, "video_publish", {
      _id: d.id,
      _publish: d.publish,
      _expected_revision: d.revision,
      _expected_publication_revision: d.publicationRevision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const videoProgressGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.videoIdSchema.parse(x))
  .handler(({ context, data }) =>
    call<v.VideoProgress>(context.supabase, "video_progress_get", { _video_id: data.id }),
  );
export const videoProgressSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.videoProgressSchema.parse(x))
  .handler(({ context, data: d }) =>
    call<v.VideoProgress>(context.supabase, "video_progress_save", {
      _video_id: d.videoId,
      _position_ms: d.positionMs,
      _content_revision: d.contentRevision,
      _expected_revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const videoHistoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) =>
    call<{ items: v.VideoHistoryItem[] }>(context.supabase, "video_my_history"),
  );
export const videoDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.videoDeleteSchema.parse(x))
  .handler(({ context, data: d }) =>
    call<{ deleted: boolean }>(context.supabase, "video_progress_delete", {
      _video_id: d.videoId,
      _expected_revision: d.revision,
      _request_id: d.requestId,
    }),
  );
export const videoAuditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.videoIdSchema.parse(x))
  .handler(({ context, data }) =>
    call<{ items: v.VideoAudit[] }>(context.supabase, "video_audit_list", { _video_id: data.id }),
  );
export const videoChoiceOptionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const result = v.videoChoiceOptionsSchema.safeParse(
      await call<unknown>(context.supabase, "video_choice_options"),
    );
    if (!result.success) throw Error("선택 콘텐츠 정보를 확인하지 못했어요. 다시 시도해 주세요.");
    return result.data;
  });
export const videoChoiceLinkSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.videoChoiceLinkSaveSchema.parse(raw))
  .handler(({ context, data: d }) =>
    call<v.VideoManaged>(context.supabase, "video_choice_link_save", {
      _video_id: d.videoId,
      _choice_key: d.choiceContentKey,
      _expected_revision: d.revision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const videoChoiceContextFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.videoChoiceContextInputSchema.parse(raw))
  .handler(async ({ context, data: d }) => {
    const result = v.videoChoiceContextSchema.safeParse(
      await call<unknown>(context.supabase, "video_choice_context", {
        _video_id: d.videoId,
        _key: d.key,
        _record_id: d.recordId,
      }),
    );
    if (!result.success) throw Error("선택 연결 정보를 확인하지 못했어요. 다시 시도해 주세요.");
    const value = result.data,
      record = value.latestRecord;
    if (
      value.actorId !== context.userId ||
      (value.video && value.video.id !== d.videoId) ||
      (record && (record.contentKey !== d.key || record.videoOrigin?.videoId !== d.videoId)) ||
      (d.recordId && record?.id !== d.recordId) ||
      (value.available &&
        (value.item?.key !== d.key ||
          (record && record.videoOrigin?.publicationRevision !== value.video?.publicationRevision)))
    )
      throw Error("선택 연결 정보를 확인하지 못했어요. 다시 시도해 주세요.");
    return value;
  });
