import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./fortune";
function checkWriteActor(expected: string | undefined, actual: string) {
  if (expected !== undefined && expected !== actual)
    throw new Error(v.fortuneNotice("FORTUNE_ACCOUNT_CHANGED"));
}
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await (
    client as {
      rpc(
        name: string,
        args: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (result.error || result.data === null)
    throw new Error(v.fortuneNotice(result.error?.message ?? ""));
  return result.data as T;
}
export const fortuneListFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({ kind: z.enum(v.fortuneKinds) })
      .strict()
      .parse(data),
  )
  .handler(({ data, context }) =>
    call<{ actorId: string; items: v.FortuneSummary[] }>(context.supabase, "fortune_record_list", {
      _kind: data.kind,
    }),
  );
export const fortuneGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => v.fortuneGetSchema.parse(data))
  .handler(({ data, context }) =>
    call<{ actorId: string; record: v.FortuneRecord }>(context.supabase, "fortune_record_get", {
      _id: data.id,
    }),
  );
export const fortuneSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => v.fortuneSaveSchema.parse(data))
  .handler(({ data, context }) => {
    checkWriteActor(data.expectedActorId, context.userId);
    return call<{ actorId: string; record: v.FortuneRecord; duplicate: boolean }>(
      context.supabase,
      "fortune_record_save",
      {
        _id: data.id,
        _kind: data.kind,
        _input: data.input,
        _expected_revision: data.revision,
        _request_id: data.requestId,
      },
    );
  });
export const fortuneDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => v.fortuneDeleteSchema.parse(data))
  .handler(({ data, context }) => {
    checkWriteActor(data.expectedActorId, context.userId);
    return call<{ actorId: string; id: string; deleted: true; duplicate: boolean }>(
      context.supabase,
      "fortune_record_delete",
      { _id: data.id, _expected_revision: data.revision, _request_id: data.requestId },
    );
  });
