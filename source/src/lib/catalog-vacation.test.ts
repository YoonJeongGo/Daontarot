import { describe, expect, it } from "vitest";
import {
  formatVacationTime,
  parseCatalogVacationProjection,
  withCatalogVacation,
} from "./catalog-vacation";

const active = {
  state: "active",
  startsAt: "2026-11-06T00:00:00Z",
  endsAt: "2026-11-06T02:00:00Z",
  asOf: "2026-11-06T00:00:00Z",
  nextBoundary: "2026-11-06T02:00:00Z",
};
describe("public vacation contract", () => {
  it("accepts the inclusive start and projects only the five public fields", () => {
    expect(
      parseCatalogVacationProjection({
        ...active,
        reason: "private",
        eventId: "private",
        subscriberIds: ["private"],
      }),
    ).toEqual(active);
    expect(withCatalogVacation({ id: "counselor", vacation: active })).toEqual({
      id: "counselor",
      vacation: active,
    });
  });
  it("accepts an upcoming interval without comparing to the device clock", () => {
    const future = {
      ...active,
      state: "scheduled",
      asOf: "2026-11-05T23:59:59Z",
      nextBoundary: active.startsAt,
    };
    expect(parseCatalogVacationProjection(future)).toEqual(future);
  });
  it("requires explicit none with all interval fields empty", () => {
    const none = {
      state: "none",
      startsAt: null,
      endsAt: null,
      nextBoundary: null,
      asOf: active.asOf,
    };
    expect(parseCatalogVacationProjection(none)).toEqual(none);
  });
  it.each([
    undefined,
    null,
    {},
    { ...active, asOf: undefined },
    { ...active, asOf: "not a date" },
    { ...active, startsAt: null },
    { ...active, nextBoundary: null },
    { ...active, asOf: active.endsAt },
    { ...active, endsAt: active.startsAt },
    { ...active, startsAt: "2026-11-06T00:00:01Z" },
    { ...active, state: "scheduled", nextBoundary: active.startsAt },
    { ...active, nextBoundary: "2026-11-06T01:00:00Z" },
    { ...active, state: "none" },
  ])(
    "rejects an unknown or contradictory result instead of treating it as absence: %j",
    (value) => {
      expect(() => parseCatalogVacationProjection(value)).toThrow("휴가 정보를 확인하지 못했어요");
    },
  );
  it("displays Korean dates across UTC midnight and preserves partial-day minutes/seconds", () => {
    expect(formatVacationTime("2026-11-05T15:00:00Z")).toBe("2026.11.06 00:00");
    expect(formatVacationTime("2026-11-06T00:30:45Z")).toBe("2026.11.06 09:30:45");
    expect(formatVacationTime("2026-11-06T09:30:00+09:00")).toBe("2026.11.06 09:30");
  });
});
