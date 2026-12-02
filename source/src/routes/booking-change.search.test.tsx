import { describe, it, expect } from "vitest";
import { Route } from "./booking-change.$bookingId";

describe("booking-change validateSearch fallback", () => {
  const validate = Route.options.validateSearch as (s: Record<string, unknown>) => {
    tab?: "change" | "history";
  };

  it("returns history when tab=history", () => {
    expect(validate({ tab: "history" })).toEqual({ tab: "history" });
  });

  it("falls back to change when tab is missing", () => {
    expect(validate({})).toEqual({ tab: "change" });
  });

  it("falls back to change for unknown string values", () => {
    expect(validate({ tab: "bogus" })).toEqual({ tab: "change" });
    expect(validate({ tab: "" })).toEqual({ tab: "change" });
    expect(validate({ tab: "HISTORY" })).toEqual({ tab: "change" });
  });

  it("falls back to change for non-string values", () => {
    expect(validate({ tab: 123 })).toEqual({ tab: "change" });
    expect(validate({ tab: null })).toEqual({ tab: "change" });
    expect(validate({ tab: true })).toEqual({ tab: "change" });
    expect(validate({ tab: ["history"] })).toEqual({ tab: "change" });
  });
});
