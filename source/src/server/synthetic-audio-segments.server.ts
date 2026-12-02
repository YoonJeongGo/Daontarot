import { validateAudioSegments } from "@/lib/audio-segments";

// Derived trial alignment only, not speech recognition. The original WAV and metadata stay unchanged.
// PCM silence inspection: first sentence ends near 2.0s; second starts near 2.9s and ends near 5.2s.
const alignment = {
  version: "synthetic-zira-segments-v1",
  sha256: "8f93f0a91603dcfa26dbaf5e1159aff85fd1e0034c1021cbe2a94072a1e5ed2b",
  durationMs: 5960,
  segments: [
    { startMs: 100, endMs: 2100, text: "This is a synthetic voice sample." },
    { startMs: 2900, endMs: 5200, text: "It contains no real consultation." },
  ],
} as const;

export function syntheticAudioSegments(asset: {
  sha256: string;
  durationMs: number;
  script: string;
}) {
  if (
    asset.sha256 !== alignment.sha256 ||
    asset.durationMs !== alignment.durationMs ||
    asset.script !== alignment.segments.map((segment) => segment.text).join(" ")
  )
    throw new Error("SYNTHETIC_ALIGNMENT_ASSET_MISMATCH");
  return {
    version: alignment.version,
    segments: validateAudioSegments(alignment.segments, asset.durationMs),
  };
}
