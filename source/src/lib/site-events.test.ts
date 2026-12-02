import { describe, expect, it } from "vitest";
import { eventSearch, eventHref, eventSaveSchema, eventValidate, eventError } from "./site-events";
describe("event input and public return state", () => {
  it("bounds search and preserves only allowed list state", () => {
    expect(
      eventSearch({ phase: "//outside", query: "  합성  ", page: -3, redirect: "//outside" }),
    ).toEqual({ phase: "all", query: "합성", page: 1 });
    expect(eventSearch({ phase: "ended", page: "2" })).toEqual({
      phase: "ended",
      query: "",
      page: 2,
    });
    expect(eventHref({ phase: "ongoing", query: "별 & 달", page: 2 })).toBe(
      "/events?phase=ongoing&query=%EB%B3%84+%26+%EB%8B%AC&page=2",
    );
  });
  it("requires real period and curated asset, and rejects reward or publication injection", () => {
    const value = {
      id: null,
      title: "제목",
      summary: "소개",
      body: "본문",
      terms: "유의",
      imageKey: "stars",
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      revision: 0,
      reason: "사유",
      requestId: "10000000-0000-4000-8000-000000000001",
    };
    expect(eventSaveSchema.safeParse(value).success).toBe(true);
    for (const patch of [
      { endsAt: value.startsAt },
      { imageKey: "//outside" },
      { reward: 5000 },
      { published: true },
      { body: "\n\t" },
    ])
      expect(eventSaveSchema.safeParse({ ...value, ...patch }).success).toBe(false);
    expect(() => eventValidate(eventSaveSchema, { ...value, title: "" })).toThrow("입력 내용을");
  });
  it("never exposes raw SQL, backend codes or client secrets as error text", () => {
    expect(eventError("EVENT_NOT_FOUND")).toContain("게시가 중단");
    expect(eventError("EVENT_CONFLICT")).toContain("최신 내용");
    expect(eventError("permission denied for relation private.hidden_table")).not.toMatch(
      /permission|private|hidden_table/,
    );
  });
});
