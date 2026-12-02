import { z } from "zod";

const segmentSchema = z
  .object({
    startMs: z.number().finite().int().nonnegative(),
    endMs: z.number().finite().int().positive(),
    text: z.string().trim().min(1).max(2000),
    speaker: z.enum(["customer", "counselor"]).optional(),
  })
  .strict();

export type AudioSegment = z.infer<typeof segmentSchema>;

/** Local synthetic transcript metadata. Invalid arrays are rejected as a whole, never repaired. */
export function validateAudioSegments(input: unknown, durationMs: number): AudioSegment[] {
  if (!Number.isFinite(durationMs) || !Number.isInteger(durationMs) || durationMs <= 0)
    throw new Error("INVALID_AUDIO_SEGMENTS");
  const segments = z.array(segmentSchema).min(1).max(200).parse(input);
  let previousEnd = 0;
  for (const segment of segments) {
    if (
      segment.startMs < previousEnd ||
      segment.endMs <= segment.startMs ||
      segment.endMs > durationMs
    )
      throw new Error("INVALID_AUDIO_SEGMENTS");
    previousEnd = segment.endMs;
  }
  return segments;
}

/** [start, end): pauses keep the selected position; silence and the media end have no highlight. */
export function activeAudioSegment(
  segments: readonly AudioSegment[],
  positionMs: number,
  durationMs: number,
) {
  if (!Number.isFinite(positionMs) || positionMs < 0 || positionMs >= durationMs) return -1;
  return segments.findIndex(
    (segment) => positionMs >= segment.startMs && positionMs < segment.endMs,
  );
}

export function audioSegmentTime(milliseconds: number) {
  const tenths = Math.floor(milliseconds / 100);
  return `${Math.floor(tenths / 600)
    .toString()
    .padStart(2, "0")}:${Math.floor((tenths % 600) / 10)
    .toString()
    .padStart(2, "0")}.${tenths % 10}`;
}
