import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./ai-conversations";
type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const response = await (client as Rpc).rpc(name, args);
  if (response.error || !response.data) throw new Error(v.aiNotice(response.error?.message ?? ""));
  return response.data as T;
}
export const aiConversationStatusFn = createServerFn({ method: "GET" }).handler(async () => {
  const { aiProviderReady, productionAiDependencies } = await import("@/server/ai-conversations");
  return { available: aiProviderReady(productionAiDependencies()), personas: v.AI_PERSONAS };
});
export const aiCreateRoomFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.aiRoomCreateSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.AiRoom>(context.supabase, "ai_create_room", {
      _persona: data.persona,
      _title: data.title,
      _request_id: data.requestId,
    }),
  );
export const aiListRoomsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.aiPageSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ items: v.AiRoom[]; total: number; page: number; size: number }>(
      context.supabase,
      "ai_list_rooms",
      { _page: data.page },
    ),
  );
export const aiGetRoomFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.aiRoomGetSchema.parse(raw))
  .handler(({ data, context }) =>
    call<v.AiRoomDetail>(context.supabase, "ai_get_room", { _id: data.id, _page: data.page }),
  );
export const aiDeleteRoomFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.aiRoomDeleteSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ id: string; deleted: boolean }>(context.supabase, "ai_delete_room", {
      _id: data.id,
      _request_id: data.requestId,
    }),
  );
export const aiEndTurnFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.aiRequestSchema.parse(raw))
  .handler(({ data, context }) =>
    call<{ status: string }>(context.supabase, "ai_end_turn", {
      _room_id: data.roomId,
      _request_id: data.requestId,
      _reason: "cancelled",
    }),
  );
export const aiSendTurnFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.aiTurnSchema.parse(raw))
  .handler(async ({ data, context }) => {
    const { runAiConversation, AiConversationError } = await import("@/server/ai-conversations");
    try {
      return await runAiConversation(data, {
        userId: context.userId,
        supabase: context.supabase as unknown as import("@/server/ai-conversations").AiRpc,
      });
    } catch (error) {
      throw new Error(v.aiNotice(error instanceof AiConversationError ? error.code : ""));
    }
  });
