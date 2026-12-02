import { describe, expect, it } from "vitest";
import {
  audioAttachInput,
  audioConsentInput,
  audioNoteSearch,
  audioReadInput,
  safeAudioReadError,
} from "./audio-notes";
import { resolveLoginRedirect } from "./login-redirect";
const id = "10000000-0000-4000-8000-000000000001";
describe("audio note private input boundaries", () => {
  it("accepts a fixed sample link only, never actor, arbitrary URL or uploaded file fields", () => {
    const value = { bookingId: id, title: "  합성 음성  ", requestId: id };
    expect(audioAttachInput.parse(value).title).toBe("합성 음성");
    for (const extra of [
      { actorId: id },
      { url: "https://untrusted.invalid/private.wav" },
      { assetKey: "other" },
      { title: " " },
      { title: "가".repeat(81) },
    ])
      expect(audioAttachInput.safeParse({ ...value, ...extra }).success).toBe(false);
    expect(
      audioConsentInput.safeParse({
        bookingId: id,
        granted: "yes",
        expectedRevision: 0,
        requestId: id,
      }).success,
    ).toBe(false);
    expect(audioReadInput.safeParse({ bookingId: id, noteId: id, revision: 0 }).success).toBe(
      false,
    );
  });
  it("preserves only a valid booking identifier through login", () => {
    expect(audioNoteSearch({ bookingId: "bad" })).toEqual({ bookingId: undefined });
    expect(
      resolveLoginRedirect(`/audio-notes?bookingId=${id}&redirectTo=https://untrusted.invalid`),
    ).toBe(`/audio-notes?bookingId=${id}`);
    expect(resolveLoginRedirect("/audio-notes?bookingId=bad")).toBe("/audio-notes");
    expect(resolveLoginRedirect("/audio-notes/%2e%2e/admin")).toBeNull();
  });
  it("keeps known permission feedback but hides arbitrary private server text", () => {
    expect(safeAudioReadError(new Error("다시 로그인해 주세요."))).toBe("다시 로그인해 주세요.");
    expect(safeAudioReadError(new Error("계정이 변경됐어요."))).toBe("다시 로그인해 주세요.");
    expect(safeAudioReadError(new Error("이 상담의 참여자만 이용할 수 있어요."))).toBe(
      "이 상담의 참여자만 이용할 수 있어요.",
    );
    expect(safeAudioReadError(new Error("비공개 제목 secret.example 비밀"))).not.toContain(
      "비공개",
    );
  });
});
