import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./audio-notes";
const labels = v.audioNoteErrors;
export async function audioRpc<T>(
  client: unknown,
  name: string,
  input: Record<string, unknown> = {},
): Promise<T> {
  const result = await (
    client as {
      rpc: (
        name: string,
        input: Record<string, unknown>,
      ) => PromiseLike<{ data: T | null; error: { message?: string } | null }>;
    }
  ).rpc(name, input);
  if (result.error || result.data == null)
    throw new Error(
      labels[result.error?.message?.match(/AUDIO_[A-Z_]+/)?.[0] ?? ""] ??
        "음성 노트를 처리하지 못했어요. 다시 시도해 주세요.",
    );
  return result.data;
}
export const listAudioNotesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) =>
    audioRpc<v.AudioNoteList>(context.supabase, "list_audio_note_bookings"),
  );
export const getAudioNoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.audioNoteQuery.parse(input))
  .handler(({ context, data }) =>
    audioRpc<v.AudioNoteView>(context.supabase, "get_audio_note", { _booking_id: data.bookingId }),
  );
export const setAudioNoteConsentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.audioConsentInput.parse(input))
  .handler(({ context, data }) =>
    audioRpc<v.AudioNoteView>(context.supabase, "set_audio_note_consent", {
      _booking_id: data.bookingId,
      _granted: data.granted,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    }),
  );
export const attachAudioNoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.audioAttachInput.parse(input))
  .handler(({ context, data }) =>
    audioRpc<v.AudioNoteView>(context.supabase, "attach_synthetic_audio_note_v2", {
      _booking_id: data.bookingId,
      _title: data.title,
      _request_id: data.requestId,
    }),
  );
export const deleteAudioNoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.audioDeleteInput.parse(input))
  .handler(({ context, data }) =>
    audioRpc<v.AudioNoteView>(context.supabase, "delete_audio_note", {
      _booking_id: data.bookingId,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    }),
  );
export const readAudioNoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.audioReadInput.parse(input))
  .handler(async ({ context, data }): Promise<v.AudioNoteBytes> => {
    const args = { _booking_id: data.bookingId, _note_id: data.noteId, _revision: data.revision };
    type Permit = {
      actorId: string;
      noteId: string;
      revision: number;
      assetKey: string;
      expiresAt: string;
    };
    const permit = await audioRpc<Permit>(context.supabase, "authorize_audio_note", args);
    const { readSyntheticAudioAsset } = await import("@/server/synthetic-audio-registry.server");
    const { asset, base64, alignment } = await readSyntheticAudioAsset(permit.assetKey);
    if (permit.assetKey !== asset.key || permit.actorId !== context.userId)
      throw new Error(labels.AUDIO_UNAVAILABLE);
    // Recheck after asset access. Previously delivered bytes cannot be recalled.
    const current = await audioRpc<Permit>(context.supabase, "authorize_audio_note", args);
    if (
      current.assetKey !== permit.assetKey ||
      current.actorId !== context.userId ||
      current.revision !== permit.revision
    )
      throw new Error(labels.AUDIO_UNAVAILABLE);
    return {
      actorId: current.actorId,
      noteId: current.noteId,
      revision: current.revision,
      expiresAt: current.expiresAt,
      base64,
      mime: asset.mime,
      bytes: asset.bytes,
      sha256: asset.sha256,
      durationMs: asset.durationMs,
      script: asset.script,
      segmentVersion: alignment.version,
      segments: alignment.segments,
    };
  });
