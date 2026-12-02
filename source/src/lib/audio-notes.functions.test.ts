import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (input: unknown) => unknown) => (input: { data: unknown; context: unknown }) =>
        fn({ ...input, data: validate(input.data) }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
import { readAudioNoteFn, attachAudioNoteFn } from "./audio-notes.functions";
import {
  syntheticAudioBase64,
  syntheticAudioMetadata,
} from "@/server/synthetic-audio-asset.server";
import { syntheticDialogueMetadata } from "@/server/synthetic-dialogue-asset.server";
const id = "10000000-0000-4000-8000-000000000001",
  note = "20000000-0000-4000-8000-000000000001";
const call = async (fn: unknown, rpc: unknown, data: unknown) =>
  (fn as (input: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { userId: id, supabase: { rpc } },
  });
describe("authenticated synthetic audio bytes", () => {
  it("contains a real internally generated PCM WAV and no runtime generator dependency", () => {
    const bytes = Buffer.from(syntheticAudioBase64, "base64");
    expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(bytes.toString("ascii", 8, 12)).toBe("WAVE");
    expect(bytes.length).toBe(syntheticAudioMetadata.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(syntheticAudioMetadata.sha256);
    expect(syntheticAudioMetadata.durationMs).toBe(5960);
  });
  it("authorizes twice as the caller and returns bytes without a public storage URL", async () => {
    const permit = {
      actorId: id,
      noteId: note,
      revision: 1,
      assetKey: "zira-synthetic-v1",
      expiresAt: "2099-01-01T00:00:00Z",
    };
    const rpc = vi.fn(async () => ({ data: permit, error: null }));
    const result = await call(readAudioNoteFn, rpc, { bookingId: id, noteId: note, revision: 1 });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("authorize_audio_note", {
      _booking_id: id,
      _note_id: note,
      _revision: 1,
    });
    expect(result).toMatchObject({
      actorId: id,
      noteId: note,
      mime: "audio/wav",
      sha256: syntheticAudioMetadata.sha256,
      segmentVersion: "synthetic-zira-segments-v1",
      segments: [
        { startMs: 100, endMs: 2100, text: "This is a synthetic voice sample." },
        { startMs: 2900, endMs: 5200, text: "It contains no real consultation." },
      ],
    });
    expect(result).not.toHaveProperty("url");
  });
  it("never returns bytes after consent changes during asset access", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: { actorId: id, noteId: note, revision: 1, assetKey: "zira-synthetic-v1" },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { message: "AUDIO_UNAVAILABLE" } });
    await expect(
      call(readAudioNoteFn, rpc, { bookingId: id, noteId: note, revision: 1 }),
    ).rejects.toThrow("현재 이 음성을 재생할 수 없어요.");
  });
  it("serves the separate four-turn asset only when both caller permits name its immutable key", async () => {
    const permit = {
      actorId: id,
      noteId: note,
      revision: 1,
      assetKey: "dialogue-synthetic-v1",
      expiresAt: "2099-01-01T00:00:00Z",
    };
    const rpc = vi.fn(async () => ({ data: permit, error: null }));
    const result = await call(readAudioNoteFn, rpc, { bookingId: id, noteId: note, revision: 1 });
    expect(result).toMatchObject({
      sha256: syntheticDialogueMetadata.sha256,
      durationMs: syntheticDialogueMetadata.durationMs,
      segmentVersion: "synthetic-dialogue-segments-v1",
      segments: syntheticDialogueMetadata.segments,
    });
    expect(
      createHash("sha256")
        .update(Buffer.from(String(result.base64), "base64"))
        .digest("hex"),
    ).toBe(syntheticDialogueMetadata.sha256);
    expect(rpc).toHaveBeenCalledTimes(2);
    rpc
      .mockReset()
      .mockResolvedValueOnce({ data: permit, error: null })
      .mockResolvedValueOnce({ data: { ...permit, assetKey: "zira-synthetic-v1" }, error: null });
    await expect(
      call(readAudioNoteFn, rpc, { bookingId: id, noteId: note, revision: 1 }),
    ).rejects.toThrow("현재 이 음성을 재생할 수 없어요.");
  });
  it("uses the append-only attach RPC without accepting a client-controlled asset path", async () => {
    const rpc = vi.fn(async () => ({ data: { actorId: id }, error: null }));
    await call(attachAudioNoteFn, rpc, { bookingId: id, title: "합성", requestId: note });
    expect(rpc).toHaveBeenCalledWith("attach_synthetic_audio_note_v2", {
      _booking_id: id,
      _title: "합성",
      _request_id: note,
    });
    await expect(
      call(attachAudioNoteFn, rpc, {
        bookingId: id,
        title: "합성",
        requestId: note,
        assetKey: "dialogue-synthetic-v1",
      }),
    ).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("rejects a different actor permit and arbitrary asset inputs before reading the sample", async () => {
    const rpc = vi.fn(async () => ({
      data: { actorId: note, noteId: note, revision: 1, assetKey: "zira-synthetic-v1" },
      error: null,
    }));
    await expect(
      call(readAudioNoteFn, rpc, { bookingId: id, noteId: note, revision: 1 }),
    ).rejects.toThrow("현재 이 음성을 재생할 수 없어요.");
    await expect(
      call(attachAudioNoteFn, rpc, {
        bookingId: id,
        title: "합성",
        requestId: note,
        url: "http://127.0.0.1/private.wav",
      }),
    ).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
