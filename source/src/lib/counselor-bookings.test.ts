import { describe, it, expect } from "vitest";
import {
  readCounselorBookingSearch,
  counselorBookingsHref,
  safeCounselorBookingsReturn,
} from "./counselor-bookings";
import { resolveLoginRedirect } from "./login-redirect";
import { staffLoginDestination } from "./staff-login";
const id = "10000000-0000-4000-8000-000000000001",
  base = "/counselor-bookings";
describe("counselor reservation list navigation", () => {
  it("keeps only the exact internal profile, status and page through detail and login", () => {
    const href = counselorBookingsHref({ profile: id, status: "confirmed", page: 2 });
    expect(safeCounselorBookingsReturn(href)).toBe(href);
    const detail = "/booking/" + id + "?" + new URLSearchParams({ bookingListReturn: href });
    expect(resolveLoginRedirect(detail)).toBe(detail);
    expect(staffLoginDestination(href, { counselor: true, operations: false, admin: false })).toBe(
      href,
    );
    expect(staffLoginDestination(href, { counselor: false, operations: false, admin: false })).toBe(
      "/mypage",
    );
    expect(readCounselorBookingSearch({ profile: [id, id], page: -1, status: "paid" })).toEqual({
      profile: "invalid",
      page: 1,
      status: "all",
    });
  });
  it.each([
    "https://outside.test",
    "//outside.test",
    base + "/other",
    base + "?status=paid",
    base + "?page=2&page=3",
    base + "?profile=no",
    base + "?next=https://outside.test",
    base + "#secret",
  ])("rejects an unverified detail return %s", (v) => {
    expect(safeCounselorBookingsReturn(v)).toBeUndefined();
    const back = new URL(
      resolveLoginRedirect("/booking/" + id + "?" + new URLSearchParams({ bookingListReturn: v }))!,
      "https://internal.invalid",
    );
    expect(back.searchParams.has("bookingListReturn")).toBe(false);
  });
});
