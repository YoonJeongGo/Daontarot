import { validateAudioSegments } from "@/lib/audio-segments";

/** Fixed local samples only. The caller's database permit chooses the asset. */
export async function readSyntheticAudioAsset(key: string) {
  if (key === "zira-synthetic-v1") {
    const { syntheticAudioMetadata: asset, syntheticAudioBase64: base64 } =
      await import("./synthetic-audio-asset.server");
    const { syntheticAudioSegments } = await import("./synthetic-audio-segments.server");
    return { asset, base64, alignment: syntheticAudioSegments(asset) };
  }
  if (key === "dialogue-synthetic-v1") {
    const { syntheticDialogueMetadata: asset, syntheticDialogueBase64: base64 } =
      await import("./synthetic-dialogue-asset.server");
    const segments = validateAudioSegments(asset.segments, asset.durationMs);
    if (
      segments.map((segment) => `${segment.speaker}: ${segment.text}`).join("\n") !== asset.script
    )
      throw new Error("SYNTHETIC_ALIGNMENT_ASSET_MISMATCH");
    return { asset, base64, alignment: { version: "synthetic-dialogue-segments-v1", segments } };
  }
  throw new Error("현재 이 음성을 재생할 수 없어요.");
}
