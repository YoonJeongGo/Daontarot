import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  playCatalogSaveSchema,
  playCallerSchema,
  playDeleteSchema,
  playGetSchema,
  playNotice,
  playSaveSchema,
  playSessionSchema,
  videoChoiceSaveSchema,
  type PlayCatalogItem,
  type PlaySession,
} from "./play-content";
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
  if (error || data === null) throw new Error(playNotice(error?.message ?? ""));
  return data as T;
}
function checkedSession(raw: unknown): PlaySession {
  const parsed = playSessionSchema.safeParse(raw);
  if (!parsed.success) throw Error("선택 기록을 확인하지 못했어요. 다시 시도해 주세요.");
  return parsed.data;
}
function requireSamePlayActor(expected: string | undefined, actual: string) {
  if (expected !== undefined && expected !== actual)
    throw new Error("로그인 계정이 바뀌었습니다. 현재 계정으로 다시 열어 주세요.");
}
// Also hide retired entries while older databases are being upgraded.
async function catalog(client: unknown, manage = false) {
  const result = await call<{ items: PlayCatalogItem[] }>(
    client,
    "play_catalog_list",
    manage ? { _manage: true } : {},
  );
  return { items: result.items.filter((item) => item.category !== "ai") };
}
export const playCatalogFn = createServerFn({ method: "GET" }).handler(async () => {
  const { publicSupabase } = await import("@/server/public-supabase");
  return catalog(publicSupabase());
});
export const playAdminCatalogFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) => catalog(context.supabase, true));
export const playCatalogSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => playCatalogSaveSchema.parse(raw))
  .handler(({ context, data: d }) =>
    call<PlayCatalogItem>(context.supabase, "play_catalog_save", {
      _key: d.key,
      _title: d.title,
      _introduction: d.introduction,
      _enabled: d.enabled,
      _visible: d.visible,
      _sort_order: d.sortOrder,
      _expected_revision: d.revision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const playSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => playSaveSchema.parse(raw))
  .handler(async ({ context, data: d }) => {
    requireSamePlayActor(d.expectedActorId, context.userId);
    const saved = checkedSession(
      await call<unknown>(context.supabase, "play_save_session", {
        _id: d.id,
        _key: d.key,
        _state: d.state,
        _expected_revision: d.revision,
        _request_id: d.requestId,
      }),
    );
    if (
      saved.videoOrigin ||
      saved.contentKey !== d.key ||
      (d.id && saved.id !== d.id) ||
      saved.revision !== d.revision + 1 ||
      JSON.stringify(saved.state) !== JSON.stringify(d.state)
    )
      throw Error("저장 결과를 확인하지 못했어요. 같은 내용으로 다시 확인해 주세요.");
    return saved;
  });
export const playMySessionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => playCallerSchema.optional().parse(raw))
  .handler(async ({ context, data }) => {
    requireSamePlayActor(data?.expectedActorId, context.userId);
    const raw = await call<{ items: unknown[] }>(context.supabase, "play_my_sessions");
    if (!Array.isArray(raw.items)) throw Error("내 기록을 확인하지 못했어요. 다시 시도해 주세요.");
    return { items: raw.items.map(checkedSession) };
  });
export const playGetSessionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => playGetSchema.parse(raw))
  .handler(async ({ context, data }) => {
    requireSamePlayActor(data.expectedActorId, context.userId);
    const result = checkedSession(
      await call<unknown>(context.supabase, "play_get_session", { _id: data.id }),
    );
    if (result.id !== data.id) throw Error("선택 기록을 확인하지 못했어요. 다시 시도해 주세요.");
    return result;
  });
export const playDeleteSessionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => playDeleteSchema.parse(raw))
  .handler(({ context, data: d }) => {
    requireSamePlayActor(d.expectedActorId, context.userId);
    return call<{ deleted: boolean }>(context.supabase, "play_delete_session", {
      _id: d.id,
      _expected_revision: d.revision,
      _request_id: d.requestId,
    });
  });
export const videoChoiceSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => videoChoiceSaveSchema.parse(raw))
  .handler(async ({ context, data: d }) => {
    const result = checkedSession(
      await call<unknown>(context.supabase, "video_choice_save_session", {
        _id: d.id,
        _video_id: d.videoId,
        _video_publication_revision: d.videoPublicationRevision,
        _key: d.key,
        _content_version: d.contentVersion,
        _execution_id: d.executionId,
        _state: d.state,
        _expected_revision: d.revision,
        _request_id: d.requestId,
      }),
    );
    const origin = result.videoOrigin;
    if (
      !origin ||
      !result.choice ||
      result.contentKey !== d.key ||
      result.choice.version !== d.contentVersion ||
      origin.videoId !== d.videoId ||
      origin.publicationRevision !== d.videoPublicationRevision ||
      origin.executionId !== d.executionId ||
      (d.id !== null && result.id !== d.id) ||
      result.revision !== d.revision + 1 ||
      JSON.stringify(result.state) !== JSON.stringify(d.state)
    )
      throw Error("선택 기록을 확인하지 못했어요. 다시 시도해 주세요.");
    return result;
  });
