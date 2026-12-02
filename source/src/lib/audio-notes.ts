import { z } from "zod";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";
import type { AudioSegment } from "./audio-segments";
const uuid = z.string().uuid();
export const audioNoteErrors: Record<string, string> = {
  AUDIO_AUTH_REQUIRED: "로그인이 필요해요.",
  AUDIO_FORBIDDEN: "이 상담의 참여자만 이용할 수 있어요.",
  AUDIO_COMPLETED_REQUIRED: "완료된 상담에서 이용할 수 있어요.",
  AUDIO_DISABLED: "이 상담의 음성 노트는 사용할 수 없어요.",
  AUDIO_INVALID: "입력 내용을 확인해 주세요.",
  AUDIO_CONFLICT: "다른 변경이 저장됐어요. 다시 확인해 주세요.",
  AUDIO_REQUEST_CONFLICT: "요청 내용이 달라졌어요. 다시 확인해 주세요.",
  AUDIO_CONSENT_REQUIRED: "양쪽 참여자의 동의가 필요해요.",
  AUDIO_TERMINAL_OR_EXISTS: "이미 연결했거나 삭제된 음성 노트예요.",
  AUDIO_UNAVAILABLE: "현재 이 음성을 재생할 수 없어요.",
  AUDIO_RATE_LIMIT: "요청이 많아요. 잠시 후 다시 시도해 주세요.",
};
export function safeAudioReadError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message === AUTHENTICATION_REQUIRED_MESSAGE || message === "계정이 변경됐어요.")
    return AUTHENTICATION_REQUIRED_MESSAGE;
  return Object.values(audioNoteErrors).includes(message)
    ? message
    : "음성 노트를 불러오지 못했어요. 다시 시도해 주세요.";
}
export const audioNoteQuery = z.object({ bookingId: uuid }).strict();
export const audioConsentInput = audioNoteQuery
  .extend({
    granted: z.boolean(),
    expectedRevision: z.number().int().nonnegative(),
    requestId: uuid,
  })
  .strict();
export const audioAttachInput = audioNoteQuery
  .extend({ title: z.string().trim().min(1).max(80), requestId: uuid })
  .strict();
export const audioDeleteInput = audioNoteQuery
  .extend({ expectedRevision: z.number().int().positive(), requestId: uuid })
  .strict();
export const audioReadInput = audioNoteQuery
  .extend({ noteId: uuid, revision: z.number().int().positive() })
  .strict();
export type AudioNoteView = {
  actorId: string;
  bookingId: string;
  peerLabel: string;
  amCustomer: boolean;
  consent: { mine: boolean; peer: boolean; revision: number };
  policy: { version: string; retentionSeconds: number; syntheticOnly: true };
  available: boolean;
  note: null | {
    id: string;
    state: "ready" | "withdrawn" | "deleted" | "expired";
    title: string | null;
    revision: number;
    createdAt: string;
    expiresAt: string;
    deletedAt: string | null;
  };
};
export type AudioNoteList = {
  actorId: string;
  items: { bookingId: string; date: string; time: string; peerLabel: string }[];
};
export type AudioNoteBytes = {
  actorId: string;
  noteId: string;
  revision: number;
  expiresAt: string;
  base64: string;
  mime: "audio/wav";
  bytes: number;
  sha256: string;
  durationMs: number;
  script: string;
  segmentVersion: string;
  segments: AudioSegment[];
};
export function audioNoteSearch(input: Record<string, unknown>) {
  return { bookingId: uuid.optional().catch(undefined).parse(input.bookingId) };
}
