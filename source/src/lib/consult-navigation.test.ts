import { describe, expect, it } from "vitest";
import { defaultParseSearch } from "@tanstack/react-router";
import {
  consultPrefillWeekOffset,
  consultProfileReturn,
  consultReturn,
  parseConsultPartySize,
  parseConsultSearch,
} from "./consult-navigation";
import { BOOKING_PARTY_SIZES } from "./booking-price";

const counselor = "20000000-0000-4000-8000-000000000001";

describe("consult public selection navigation", () => {
  it("retains the missing legacy default separately from explicit valid party sizes", () => {
    expect(parseConsultSearch({})).toEqual({});
    expect(parseConsultPartySize(undefined)).toBeUndefined();
    expect(consultReturn({ tarotistId: counselor })).toBe(`/consult?tarotistId=${counselor}`);
    for (const value of BOOKING_PARTY_SIZES) {
      expect(parseConsultPartySize(value)).toBe(value);
      expect(parseConsultPartySize(String(value))).toBe(value);
    }
  });

  it.each([
    0,
    -1,
    1.5,
    7,
    NaN,
    Infinity,
    null,
    true,
    false,
    "",
    " 3 ",
    "03",
    "3.0",
    "3e0",
    "three",
    [],
    [3],
    { value: 3 },
  ])("keeps invalid supplied party size %j distinct from missing", (value) => {
    expect(parseConsultSearch({ partySize: value }).partySize).toBe("invalid");
    expect(consultReturn(parseConsultSearch({ partySize: value }))).toBe(
      "/consult?partySize=invalid",
    );
  });

  it.each([
    "partySize=1.0",
    "partySize=1e0",
    "partySize=%223%22",
    "partySize=%20%203%20",
    "partySize=3&partySize=3",
    "partySize=2&partySize=4",
    "partySize=%5B3%5D",
    "partySize=null",
    "partySize=true",
  ])("rejects the actual raw URL after TanStack parsing: %s", (query) => {
    const rawSearch = `?${query}`;
    const tanstackParsed = defaultParseSearch(rawSearch);
    expect(parseConsultSearch(tanstackParsed, rawSearch).partySize).toBe("invalid");
  });

  it("preserves counselor, date, time and list context through a detail round trip", () => {
    const original = parseConsultSearch({
      tarotistId: counselor,
      partySize: 3,
      date: "2026-11-10",
      time: "14:30",
      query: "공개 고민",
      region: "서울",
      concern: "가족",
      field: "tarot",
      method: "booking",
      online: true,
      today: false,
      coupons: true,
      sort: "price_asc",
      page: 2,
      searchGroup: "counselors",
      discoveryMode: "nearby",
      discoveryArea: "seoul",
      discoveryPage: 2,
      homeRank: "hot",
      consulted: true,
      memo: "private",
      name: "private",
      phone: "private",
      latitude: 37.6,
      longitude: 127,
      returnTo: "https://outside.invalid",
      party_size: 6,
    });
    const detail = new URL(consultProfileReturn(original), "https://local.invalid");
    expect(detail.pathname).toBe(`/counselors/${counselor}`);
    expect(detail.searchParams.has("tarotistId")).toBe(false);
    const fromDetail = parseConsultSearch(
      { ...defaultParseSearch(detail.search), tarotistId: counselor },
      detail.search,
    );
    expect(fromDetail).toEqual(original);
    const restored = new URL(consultReturn(fromDetail), "https://local.invalid");
    for (const key of ["memo", "name", "phone", "latitude", "longitude", "returnTo", "party_size"])
      expect(restored.searchParams.has(key)).toBe(false);
    expect(restored.searchParams.get("partySize")).toBe("3");
    expect(restored.searchParams.get("page")).toBe("2");
    expect(restored.searchParams.get("discoveryPage")).toBe("2");
    expect(restored.searchParams.get("consulted")).toBe("true");
  });
  it.each(["123", "true", "false", "null", "[1,2]", '{"public":true}'])(
    "keeps the textual query %s textual through actual router serialization",
    (query) => {
      const selection = parseConsultSearch({ tarotistId: counselor, partySize: 3, query });
      const detail = new URL(consultProfileReturn(selection), "https://local.invalid");
      const restored = parseConsultSearch(
        { ...defaultParseSearch(detail.search), tarotistId: counselor },
        detail.search,
      );
      expect(restored.query).toBe(query);
      const destination = new URL(consultReturn(restored), "https://local.invalid");
      expect(
        parseConsultSearch(defaultParseSearch(destination.search), destination.search).query,
      ).toBe(query);
    },
  );

  it("does not turn malformed selections or destinations into another booking", () => {
    expect(
      parseConsultSearch({
        tarotistId: [counselor],
        date: "2026-02-30",
        time: "24:00",
        partySize: [2, 3],
      }),
    ).toEqual({ partySize: "invalid" });
    expect(consultProfileReturn({ tarotistId: "https://outside.invalid", partySize: 3 })).toBe(
      "/counselors",
    );
    expect(
      parseConsultSearch({
        tarotistId: counselor,
        partySize: 2,
        discoveryMode: "nearby",
        discoveryConcerns: "unsupported",
      }),
    ).toEqual({ tarotistId: counselor, partySize: 2 });
  });
});

describe("consult prefilled rolling calendar", () => {
  it("keeps dates inside today's seven-day range across Sunday and month boundaries", () => {
    const now = new Date("2026-10-30T15:10:00Z"); // October 31 in Korea.
    for (const date of ["2026-10-31", "2026-11-01", "2026-11-03", "2026-11-06"])
      expect(consultPrefillWeekOffset(date, now)).toBe(0);
    expect(consultPrefillWeekOffset("2026-11-07", now)).toBe(1);
    expect(consultPrefillWeekOffset("2026-11-13", now)).toBe(1);
    expect(consultPrefillWeekOffset("2026-11-14", now)).toBe(2);
  });
  it("uses the Korean date before and after midnight independently of local UTC date", () => {
    expect(consultPrefillWeekOffset("2026-11-06", new Date("2026-10-30T14:59:59Z"))).toBe(1);
    expect(consultPrefillWeekOffset("2026-11-06", new Date("2026-10-30T15:00:00Z"))).toBe(0);
    expect(consultPrefillWeekOffset("2027-01-06", new Date("2026-12-30T15:00:00Z"))).toBe(0);
    expect(consultPrefillWeekOffset("2028-03-01", new Date("2028-02-22T15:00:00Z"))).toBe(1);
  });
  it("keeps the current page for absent, invalid or past prefill dates", () => {
    for (const date of [null, undefined, "", "2026-02-30", "bad", "2026-10-01"])
      expect(consultPrefillWeekOffset(date, new Date("2026-10-30T15:00:00Z"))).toBe(0);
  });
});

it("keeps the counseling-note list filter when returning through a booking or a profile", () => {
  const input = {
    tarotistId: "20000000-0000-4000-8000-000000000001",
    noteSupport: true,
    query: "타로",
  };
  for (const href of [consultProfileReturn(input), consultReturn(input)]) {
    expect(new URL(href, "https://local.invalid").searchParams.get("noteSupport")).toBe("true");
  }
});
