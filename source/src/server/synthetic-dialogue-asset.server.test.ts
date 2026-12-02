import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  syntheticDialogueBase64,
  syntheticDialogueMetadata as metadata,
} from "./synthetic-dialogue-asset.server";

const wav = Buffer.from(syntheticDialogueBase64, "base64");
const pcm = wav.subarray(44);
const script = [
  { speaker: "customer", text: "This is a fictional customer speaking in a synthetic sample." },
  {
    speaker: "counselor",
    text: "This is a fictional counselor. No real consultation is included.",
  },
  { speaker: "customer", text: "Please use this sample only to try the transcript controls." },
  { speaker: "counselor", text: "You can select each turn to move to that part of the audio." },
];

describe("fixed local synthetic dialogue WAV (not consultation or STT evidence)", () => {
  it("decodes a complete PCM16 mono 16kHz RIFF file with exact byte counts", () => {
    expect(metadata.key).toBe("dialogue-synthetic-v1");
    expect(metadata.mime).toBe("audio/wav");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.toString("ascii", 12, 16)).toBe("fmt ");
    expect(wav.readUInt32LE(16)).toBe(16);
    expect(wav.readUInt16LE(20)).toBe(1);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt32LE(28)).toBe(32_000);
    expect(wav.readUInt16LE(32)).toBe(2);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString("ascii", 36, 40)).toBe("data");
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.length).toBe(metadata.bytes);
    expect(wav.length).toBe(567_084);
    expect(pcm.length % 2).toBe(0);
  });

  it("matches the generated v1 fingerprint and exact sample-based duration", () => {
    const sha256 = createHash("sha256").update(wav).digest("hex");
    expect(sha256).toBe(metadata.sha256);
    expect(sha256).toBe("f9b3f5e9cc62dd55f9dee010a090c36f8a42a452ccc8f0b6aa5e32d5cbe469d3");
    expect(metadata.durationMs).toBe(17_720);
    expect((pcm.length / 2 / 16_000) * 1000).toBe(metadata.durationMs);
    expect(wav.toString("base64")).toBe(syntheticDialogueBase64);
  });

  it("keeps all four source-script turns and explicit scripted role labels", () => {
    expect(metadata.segments).toHaveLength(4);
    expect(metadata.segments.map(({ speaker, text }) => ({ speaker, text }))).toEqual(script);
    expect(metadata.script).toBe(
      script.map(({ speaker, text }) => `${speaker}: ${text}`).join("\n"),
    );
    expect(metadata.segments.map(({ speaker }) => speaker)).toEqual([
      "customer",
      "counselor",
      "customer",
      "counselor",
    ]);
  });

  it("locates every turn at an exact integer-ms sample boundary within the complete audio", () => {
    expect(metadata.segments.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 3870],
      [4070, 9305],
      [9505, 13720],
      [13920, 17720],
    ]);
    let previousEnd = 0;
    for (const [index, segment] of metadata.segments.entries()) {
      expect(Number.isInteger(segment.startMs)).toBe(true);
      expect(Number.isInteger(segment.endMs)).toBe(true);
      expect(segment.endMs).toBeGreaterThan(segment.startMs);
      expect(segment.endMs).toBeLessThanOrEqual(metadata.durationMs);
      expect(segment.startMs).toBe(previousEnd + (index === 0 ? 0 : 200));
      expect(Number.isInteger(segment.startMs * 16)).toBe(true);
      expect(Number.isInteger(segment.endMs * 16)).toBe(true);
      previousEnd = segment.endMs;
    }
    expect(previousEnd).toBe(metadata.durationMs);
  });

  it("contains non-silent speech PCM in each turn and only zero PCM in the exact 200ms gaps", () => {
    for (const [index, segment] of metadata.segments.entries()) {
      const samples = pcm.subarray(segment.startMs * 32, segment.endMs * 32);
      let peak = 0,
        energy = 0;
      for (let byte = 0; byte < samples.length; byte += 2) {
        const value = samples.readInt16LE(byte);
        peak = Math.max(peak, Math.abs(value));
        energy += value * value;
      }
      expect(peak).toBeGreaterThan(100);
      expect(Math.sqrt(energy / (samples.length / 2))).toBeGreaterThan(50);
      const next = metadata.segments[index + 1];
      if (next) {
        const gap = pcm.subarray(segment.endMs * 32, next.startMs * 32);
        expect(gap.length).toBe(3200 * 2);
        expect(gap.every((byte) => byte === 0)).toBe(true);
      }
    }
  });
});
