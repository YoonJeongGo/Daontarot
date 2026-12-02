import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const cursorSchema = z.object({
  time: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});
export const historyInput = z.object({
  cursor: cursorSchema.nullish(),
  snapshot: z.string().datetime({ offset: true }).nullish(),
});
const readingSchema = z.object({
  id: z.string().uuid(),
  question: z.string(),
  interpretation: z.string().nullable(),
  created_at: z.string(),
  cards: z.array(z.object({ position: z.string(), name: z.string(), meaning: z.string() })),
});
export type HistoryReading = z.infer<typeof readingSchema>;
export type HistoryCursor = z.infer<typeof cursorSchema>;
export interface HistoryRpc {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export async function listHistory(client: HistoryRpc, raw: unknown) {
  const data = historyInput.parse(raw);
  const result = await client.rpc("list_own_tarot_history", {
    p_before_time: data.cursor?.time ?? null,
    p_before_id: data.cursor?.id ?? null,
    p_snapshot: data.snapshot ?? null,
    p_limit: 10,
  });
  if (result.error) throw new Error("타로 기록을 불러오지 못했어요. 다시 시도해주세요.");
  const parsed = z
    .object({
      items: z.array(readingSchema),
      total: z.number().int().nonnegative(),
      snapshot: z.string(),
    })
    .parse(result.data);
  const items = parsed.items.slice(0, 10),
    last = items.at(-1);
  return {
    ...parsed,
    items,
    next: parsed.items.length > 10 && last ? { time: last.created_at, id: last.id } : null,
  };
}
export async function deleteHistory(client: HistoryRpc, raw: unknown) {
  const { id } = z.object({ id: z.string().uuid() }).parse(raw);
  const result = await client.rpc("delete_own_tarot_reading", { p_reading_id: id });
  if (result.error) throw new Error("기록을 삭제하지 못했어요. 다시 시도해주세요.");
  const row = z.object({ id: z.string().uuid(), deleted: z.boolean() }).parse(result.data);
  if (row.id !== id) throw new Error("삭제 결과를 확인하지 못했어요.");
  return row;
}
export const listTarotHistoryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: z.infer<typeof historyInput>) => historyInput.parse(raw))
  .handler(({ data, context }) => listHistory(context.supabase as unknown as HistoryRpc, data));
export const deleteTarotHistoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: { id: string }) => z.object({ id: z.string().uuid() }).parse(raw))
  .handler(({ data, context }) => deleteHistory(context.supabase as unknown as HistoryRpc, data));
