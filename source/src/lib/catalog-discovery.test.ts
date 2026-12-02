import { describe, expect, it } from "vitest";
import {
  catalogExtensionSchema,
  catalogFaqPublishSchema,
  coarseOrigin,
  coarseOriginSchema,
  discoverySchema,
  saveDiscoveryPreferencesSchema,
  popularTopicsSchema,
} from "./catalog-discovery";
describe("catalog discovery privacy input", () => {
  it("rounds before transport and rejects precise coordinates or nonfinite values", () => {
    expect(coarseOrigin(37.56654, 126.97811)).toEqual({ latitude: 37.6, longitude: 127 });
    expect(coarseOriginSchema.safeParse({ latitude: 37.56654, longitude: 126.97811 }).success).toBe(
      false,
    );
    expect(() => coarseOrigin(NaN, Infinity)).toThrow();
    expect(
      discoverySchema.safeParse({ mode: "nearby", concerns: [], origin: null, page: 1 }).success,
    ).toBe(false);
    expect(
      discoverySchema.safeParse({
        mode: "nearby",
        concerns: [],
        origin: { latitude: 37.6, longitude: 127 },
        page: 1,
        userId: "other",
      }).success,
    ).toBe(false);
  });
  it("accepts fixed topics only and requires an expected preference revision", () => {
    expect(saveDiscoveryPreferencesSchema.parse({ concerns: ["진로"], revision: 0 })).toEqual({
      concerns: ["진로"],
      revision: 0,
    });
    for (const value of [
      { concerns: ["진로", "진로"], revision: 0 },
      { concerns: ["개인 상세 질문"], revision: 0 },
      { concerns: [] },
      { concerns: [], revision: 0, userId: "other" },
    ])
      expect(saveDiscoveryPreferencesSchema.safeParse(value).success).toBe(false);
  });
  it("bounds public area and FAQ edits while keeping publication CAS independent", () => {
    const base = {
      counselorId: "20000000-0000-4000-8000-000000000001",
      revision: 1,
      area: "seoul",
      faqs: [{ question: "질문", answer: "답변" }],
    };
    expect(catalogExtensionSchema.safeParse(base).success).toBe(true);
    for (const patch of [
      { area: "상세 주소" },
      { faqs: [{ question: " ", answer: "답변" }] },
      { latitude: 37.1 },
    ])
      expect(catalogExtensionSchema.safeParse({ ...base, ...patch }).success).toBe(false);
    expect(
      catalogFaqPublishSchema.safeParse({
        counselorId: base.counselorId,
        revision: 1,
        publish: true,
      }).success,
    ).toBe(false);
  });
});

describe("public fixed-topic snapshot contract", () => {
  const legacy = { days: 7, minimumMembers: 5, items: [{ topic: "진로" }] };
  const current = {
    ...legacy,
    computedAt: "2026-11-01T15:00:00Z",
    windowStart: "2026-10-27",
    windowEnd: "2026-11-02",
    timeZone: "Asia/Seoul",
  };
  it("accepts additive current metadata and the unchanged SQL141 projection", () => {
    expect(popularTopicsSchema.parse(legacy)).toEqual(legacy);
    expect(popularTopicsSchema.parse(current)).toEqual(current);
    expect(
      popularTopicsSchema.parse({ ...current, computedAt: "2026-11-02T00:00:00+09:00", items: [] })
        .items,
    ).toEqual([]);
  });
  it.each([
    { days: 6 },
    { minimumMembers: 4 },
    { items: [{ topic: "비공개 개인 질문" }] },
    { items: [{ topic: "진로" }, { topic: "진로" }] },
    { items: [{ topic: "진로", members: 5 }] },
    { userIds: ["private"] },
    { computedAt: "not-a-time" },
    { computedAt: "2026-11-01T14:59:59Z" },
    { windowStart: "2026-10-26" },
    { windowStart: "2026-02-30" },
    { windowEnd: "2026-11-01" },
    { timeZone: "UTC" },
    { windowStart: undefined },
  ])("rejects malformed or private projection %j", (patch) => {
    expect(popularTopicsSchema.safeParse({ ...current, ...patch }).success).toBe(false);
  });
  it("does not accept one time field as a complete legacy snapshot", () => {
    expect(
      popularTopicsSchema.safeParse({ ...legacy, computedAt: current.computedAt }).success,
    ).toBe(false);
  });
});
