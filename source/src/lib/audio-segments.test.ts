import { describe, expect, it } from "vitest";
import { activeAudioSegment, audioSegmentTime, validateAudioSegments } from "./audio-segments";
import { syntheticAudioSegments } from "@/server/synthetic-audio-segments.server";
import { syntheticAudioMetadata } from "@/server/synthetic-audio-asset.server";

const segments = [
  { startMs: 100, endMs: 2100, text: "First" },
  { startMs: 2900, endMs: 5200, text: "Second" },
];
describe("synthetic transcript timing", () => {
  it("keeps ordered segments and permits intentional silence", () => {
    expect(validateAudioSegments(segments, 5960)).toEqual(segments);
    expect(audioSegmentTime(2900)).toBe("00:02.9");
  });
  it("accepts explicit synthetic dialogue roles without assigning a role to old sample text", () => {
    expect(validateAudioSegments(segments, 5960)[0]).not.toHaveProperty("speaker");
    const dialogue = [
      { ...segments[0], speaker: "customer" },
      { ...segments[1], speaker: "counselor" },
    ];
    expect(validateAudioSegments(dialogue, 5960)).toEqual(dialogue);
    expect(() =>
      validateAudioSegments([{ ...segments[0], speaker: "detected-person" }], 5960),
    ).toThrow();
  });
  it.each([
    [0, -1],
    [99, -1],
    [100, 0],
    [2099, 0],
    [2100, -1],
    [2500, -1],
    [2899, -1],
    [2900, 1],
    [5199, 1],
    [5200, -1],
    [5960, -1],
    [-1, -1],
    [NaN, -1],
    [Infinity, -1],
  ])("position %s has segment %s with half-open intervals", (position, expected) => {
    expect(activeAudioSegment(segments, position, 5960)).toBe(expected);
  });
  it("uses the following segment at a shared boundary", () => {
    expect(
      activeAudioSegment(
        [
          { startMs: 0, endMs: 1000, text: "One" },
          { startMs: 1000, endMs: 2000, text: "Two" },
        ],
        1000,
        2000,
      ),
    ).toBe(1);
  });
  it.each([NaN, Infinity, -1, 0, 5960.5])("rejects duration %s", (duration) => {
    expect(() => validateAudioSegments(segments, duration)).toThrow();
  });
  it.each([
    [],
    null,
    [{ startMs: NaN, endMs: 1000, text: "Bad" }],
    [{ startMs: 0, endMs: Infinity, text: "Bad" }],
    [{ startMs: -1, endMs: 1000, text: "Bad" }],
    [{ startMs: 1000, endMs: 1000, text: "Bad" }],
    [{ startMs: 2000, endMs: 1000, text: "Bad" }],
    [{ startMs: 0, endMs: 5961, text: "Bad" }],
    [{ startMs: 0, endMs: 1000, text: "  " }],
    [{ startMs: 0, endMs: 1000, text: "Bad", url: "untrusted" }],
    [segments[1], segments[0]],
    [segments[0], { ...segments[1], startMs: 2000 }],
  ])("rejects malformed or overlapping metadata %j without sorting/clamping", (input) => {
    expect(() => validateAudioSegments(input, 5960)).toThrow();
  });
  it("binds derived synthetic alignment to the unchanged WAV hash, duration and original script", () => {
    expect(syntheticAudioSegments(syntheticAudioMetadata)).toMatchObject({
      version: "synthetic-zira-segments-v1",
      segments: [
        { startMs: 100, endMs: 2100 },
        { startMs: 2900, endMs: 5200 },
      ],
    });
    for (const patch of [{ sha256: "wrong" }, { durationMs: 6000 }, { script: "different" }])
      expect(() => syntheticAudioSegments({ ...syntheticAudioMetadata, ...patch })).toThrow(
        "ASSET_MISMATCH",
      );
  });
});
