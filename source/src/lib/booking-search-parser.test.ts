import { describe, expect, it } from "vitest";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";
import { parseBookingSearch } from "./booking-search-parser";

describe("booking quantity before router normalization", () => {
  it.each(["0", "-1", "1.5", "7", "nope", "1.0", "1e0", "%223%22", "3&partySize=4", "", "01"])(
    "retains invalid lexical input %s through canonical redirects",
    (value) => {
      const first = parseBookingSearch("?partySize=" + value);
      expect(first.partySize).toBe("invalid");
      expect(parseBookingSearch(defaultStringifySearch(first)).partySize).toBe("invalid");
    },
  );
  it.each([1, 2, 3, 4, 5, 6])("keeps valid %s", (n) =>
    expect(parseBookingSearch("?partySize=" + n).partySize).toBe(n),
  );
  it("leaves every unrelated parser value and missing quantity unchanged", () => {
    const raw = "?query=test&page=2&online=true&other=%5B1%2C2%5D";
    expect(parseBookingSearch(raw)).toEqual(defaultParseSearch(raw));
    expect(parseBookingSearch(raw)).not.toHaveProperty("partySize");
  });
});
