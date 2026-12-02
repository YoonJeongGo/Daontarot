import { describe, expect, it } from "vitest";
import {
  inquiryMessagesSchema,
  inquiryReadSchema,
  inquirySendSchema,
  mergeInquiryMessages,
} from "./inquiry-chat";
const roomId = "30000000-0000-4000-8000-000000000001";
describe("inquiry input and sequence handling", () => {
  it("requires one cursor direction and bounded whole sequence ids", () => {
    expect(inquiryMessagesSchema.parse({ roomId })).toEqual({
      roomId,
      afterSeq: null,
      beforeSeq: null,
    });
    for (const patch of [
      { afterSeq: -1 },
      { afterSeq: 1.5 },
      { afterSeq: 1, beforeSeq: 5 },
      { beforeSeq: 0 },
      { senderId: "other" },
    ])
      expect(inquiryMessagesSchema.safeParse({ roomId, ...patch }).success).toBe(false);
    expect(
      inquiryReadSchema.safeParse({ roomId, throughSeq: Number.MAX_SAFE_INTEGER + 1 }).success,
    ).toBe(false);
  });
  it("requires caller-independent message body and request UUID, rejects blank/too long", () => {
    const base = { roomId, requestId: "40000000-0000-4000-8000-000000000001", body: "문의" };
    expect(inquirySendSchema.safeParse(base).success).toBe(true);
    for (const patch of [
      { body: "\t\n" },
      { body: "a".repeat(4001) },
      { requestId: "bad" },
      { senderId: "other" },
    ])
      expect(inquirySendSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });
  it("merges reconnect overlaps and previous pages without dropping or duplicating sequence", () => {
    const msg = (seq: number, body = String(seq)) => ({
      seq,
      body,
      mine: false,
      createdAt: "2026-10-27T00:00:00Z",
    });
    expect(mergeInquiryMessages([msg(3), msg(4)], [msg(1), msg(2), msg(3, "재조회")])).toEqual([
      msg(1),
      msg(2),
      msg(3, "재조회"),
      msg(4),
    ]);
  });
});
