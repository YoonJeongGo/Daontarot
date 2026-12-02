import { describe, expect, it } from "vitest";
import { exportHistoryBounds, recentExportRange } from "./export-history-range";

describe("historical export creation range", () => {
  it.each([
    [7, "2026-10-21"],
    [14, "2026-10-14"],
    [30, "2026-09-28"],
  ] as const)(
    "recent %i days includes today and earlier days, never future schedules",
    (days, from) =>
      expect(recentExportRange(days, new Date("2026-10-26T15:01:00Z"))).toEqual({
        from,
        to: "2026-10-27",
      }),
  );
  it("converts inclusive Korean calendar boundaries independently of the browser timezone", () => {
    expect(exportHistoryBounds("2026-10-21", "2026-10-27")).toEqual({
      from: "2026-10-20T15:00:00.000Z",
      to: "2026-10-27T14:59:59.999Z",
    });
    expect(recentExportRange(7, new Date("2026-12-31T15:00:00Z"))).toEqual({
      from: "2026-12-26",
      to: "2027-01-01",
    });
  });
  it("rejects invalid and reversed ranges without sending an unbounded history query", () => {
    expect(() => exportHistoryBounds("2026-02-30", "2026-03-02")).toThrow();
    expect(() => exportHistoryBounds("2026-10-28", "2026-10-27")).toThrow();
    expect(exportHistoryBounds("", "")).toEqual({ from: null, to: null });
  });
});
