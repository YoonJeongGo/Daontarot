import { describe, it, expect } from "vitest";
import {
  qwrHref,
  readQwrSearch,
  qwrCreateSchema,
  qwrActionSchema,
  qwrPolicySchema,
  safeQwrReadError,
  qwrNotice,
} from "./question-recruitment";
const id = "12345678-1234-4000-8000-123456789abc";
describe("recruitment inputs and URL state", () => {
  it("round trips scope, type, status, sort, page, detail and return position", () => {
    const s = readQwrSearch({
      scope: "participating",
      kind: "choice",
      status: "closed",
      sort: "answers",
      page: "2",
      id,
      position: "900",
    });
    const url = new URL(qwrHref(s), "https://test.invalid");
    expect(readQwrSearch(Object.fromEntries(url.searchParams))).toEqual(s);
    expect(readQwrSearch({ id: "javascript:x", page: -1 }).id).toBeUndefined();
  });
  it("requires validated content and rejects client money, policy and ownership inputs", () => {
    const p = {
      ticketId: id,
      title: "공개 질문",
      body: "질문 내용",
      kind: "choice",
      options: ["하나", "둘"],
      requestId: id,
    };
    expect(qwrCreateSchema.safeParse(p).success).toBe(true);
    for (const extra of [
      { ownerId: id },
      { targetCount: 30 },
      { amount: 500 },
      { deadlineAt: "2099-01-01" },
      { visibility: "private" },
    ])
      expect(qwrCreateSchema.safeParse({ ...p, ...extra }).success).toBe(false);
    expect(qwrCreateSchema.safeParse({ ...p, options: ["같음", "같음"] }).success).toBe(false);
  });
  it("requires explicit version policy target and removes no action boundaries", () => {
    expect(
      qwrPolicySchema.safeParse({
        title: "시험",
        deadlineMinutes: 1,
        targetCount: 2,
        requestId: id,
      }).success,
    ).toBe(true);
    expect(
      qwrPolicySchema.safeParse({
        title: "시험",
        deadlineMinutes: 0,
        targetCount: 1,
        requestId: id,
      }).success,
    ).toBe(false);
    expect(
      qwrActionSchema.safeParse({
        id,
        action: "answer",
        expectedRevision: 1,
        counselorId: null,
        body: "답변",
        choice: 0,
        reason: "",
        requestId: id,
        ownerId: id,
      }).success,
    ).toBe(false);
  });
  it("preserves only exact locally authored notices and hides raw SQL detail", () => {
    expect(safeQwrReadError(new Error(qwrNotice("QWF_FULL")))).toBe("모집 인원이 찼어요.");
    expect(safeQwrReadError(new Error("private.table password leaked"))).not.toContain("private");
    expect(safeQwrReadError(new Error("모집 인원이 찼어요. private"))).not.toContain("private");
  });
});
