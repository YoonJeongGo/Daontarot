import { describe, expect, it } from "vitest";
import { resolveLoginRedirect } from "./login-redirect";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";

describe("reference feature login destinations", () => {
  it("accepts one room UUID for a booking return and omits unrelated or ambiguous inputs", () => {
    const booking = "/booking/20000000-0000-4000-8000-000000000001";
    const room = "30000000-0000-4000-8000-000000000002";
    expect(resolveLoginRedirect(`${booking}?inquiryRoom=${room}&note=private`)).toBe(
      `${booking}?inquiryRoom=${room}`,
    );
    expect(resolveLoginRedirect(`${booking}?inquiryRoom=${room}&inquiryRoom=${room}`)).toBe(
      booking,
    );
    expect(resolveLoginRedirect(`${booking}?inquiryRoom=other`)).toBe(booking);
    const previous = `${booking}?${new URLSearchParams({ historyReturn: "/payments/history" })}`;
    expect(resolveLoginRedirect(`${previous}&inquiryRoom=${room}`)).toBe(previous);
  });
  it("returns the counselor only to a validated profile and the requested review view", () => {
    const profile = "20000000-0000-4000-8000-000000000001";
    expect(
      resolveLoginRedirect(
        "/tarotist-availability?profile=" + profile + "&view=reviews&reply=private#other",
      ),
    ).toBe("/tarotist-availability?profile=" + profile + "&view=reviews");
    expect(resolveLoginRedirect("/tarotist-availability?view=private")).toBe(
      "/tarotist-availability",
    );
    const selection = "/tarotist-availability?profile=" + profile + "&view=reviews";
    expect(resolveLoginRedirect(selection + "&date=2028-02-29&note=private")).toBe(
      selection + "&date=2028-02-29",
    );
    for (const invalid of [
      "2026-02-29",
      "2026-02-30",
      "0000-01-01",
      "2026-10-30&date=2026-10-30",
      "2026-10-30&date=2026-10-31",
    ]) {
      expect(resolveLoginRedirect(selection + "&date=" + invalid)).toBe(selection);
    }
  });
  it("restores only public booking choices from a reserve login return", () => {
    const counselor = "20000000-0000-4000-8000-000000000001";
    const selection =
      "/reserve?tarotistId=" + counselor + "&date=2099-01-05&time=10%3A30&partySize=3";
    expect(
      resolveLoginRedirect(
        selection + "&contact=private&depositor=private&query=private&redirectTo=outside#private",
      ),
    ).toBe(selection);
    expect(resolveLoginRedirect("/reserve?partySize=3&partySize=3&tarotistId=bad&time=25:90")).toBe(
      "/reserve?partySize=invalid",
    );
    expect(resolveLoginRedirect("/reserve?contact=private")).toBe("/reserve");
  });
  it.each(["fortune", "compatibility"])(
    "canonicalizes case in a private %s record UUID",
    (route) => {
      const id = "AAAABBBB-CCCC-4DDD-8EEE-FFFFFFAAAAAA";
      expect(resolveLoginRedirect(`/${route}?recordId=${id}`)).toBe(
        `/${route}?recordId=${id.toLowerCase()}`,
      );
    },
  );
  it("keeps only the selected fortune record and its allowlisted origin", () => {
    const recordId = "11111111-1111-4111-8111-111111111111";
    const source = `/fortune?from=home&recordId=${recordId}&birthDate=private&consent=true&returnTo=https://outside.invalid`;
    expect(resolveLoginRedirect(source)).toBe(`/fortune?recordId=${recordId}&from=home`);
    expect(resolveLoginRedirect("/fortune?from=mypage")).toBe("/fortune?from=mypage");
    expect(resolveLoginRedirect(`/fortune?from=//outside&recordId=${recordId}`)).toBe(
      `/fortune?recordId=${recordId}`,
    );
    expect(resolveLoginRedirect("/fortune?from=home&from=mypage&recordId=bad")).toBe("/fortune");
    expect(
      resolveLoginRedirect(`/fortune?from=home&recordId=${recordId}&recordId=${recordId}`),
    ).toBe("/fortune?from=home");
    expect(resolveLoginRedirect("/compatibility?from=home")).toBe("/compatibility");
  });
  it("preserves a single point-history page without caller input or external return values", () => {
    expect(resolveLoginRedirect("/benefits?view=points&page=2&ownerId=other&back=//outside")).toBe(
      "/benefits?view=points&page=2",
    );
    expect(resolveLoginRedirect("/benefits?view=points&page=10001")).toBe("/benefits?view=points");
    expect(resolveLoginRedirect("/benefits?view=points&page=2&page=3")).toBeNull();
  });
  it("keeps one explicit coupon view and rejects duplicate selections", () => {
    expect(
      resolveLoginRedirect("/benefits?view=coupons&ownerId=other&redirectTo=//outside#private"),
    ).toBe("/benefits?view=coupons");
    expect(resolveLoginRedirect("/benefits?view=unknown")).toBe("/benefits");
    expect(resolveLoginRedirect("/benefits?view=coupons&view=coupons")).toBeNull();
    expect(resolveLoginRedirect("/benefits?view=coupons&view=unknown")).toBeNull();
  });
  it("retains only the selected favorites view on the My Page return", () => {
    expect(
      resolveLoginRedirect(
        "/mypage?view=favorites&ownerId=other&redirectTo=https://outside.invalid#other",
      ),
    ).toBe("/mypage?view=favorites");
    expect(resolveLoginRedirect("/mypage?view=unknown")).toBe("/mypage");
    expect(resolveLoginRedirect("/mypage?view=favorites&view=favorites")).toBeNull();
  });
  it("keeps the onboarding inquiry topic through login without private text or another redirect", () => {
    expect(
      resolveLoginRedirect(
        "/support?topic=onboarding&subject=private&body=private&redirectTo=https://outside.invalid#private",
      ),
    ).toBe("/support?topic=onboarding");
    expect(resolveLoginRedirect("/support?topic=other")).toBe("/support?topic=other");
    expect(resolveLoginRedirect("/support?topic=unknown")).toBe("/support");
    expect(resolveLoginRedirect("/support?topic=onboarding&topic=booking")).toBeNull();
    expect(resolveLoginRedirect("/support?topic=onboarding&topic=onboarding")).toBeNull();
  });
  it.each(["123", "true", "false", "null", "[1,2]", '{"public":true}'])(
    "keeps textual consultation search %s through login and real router serialization",
    (query) => {
      const destination = "/consult" + defaultStringifySearch({ query, partySize: 3, page: 2 });
      const result = resolveLoginRedirect(destination)!;
      expect(defaultParseSearch(new URL(result, "https://local.invalid").search)).toMatchObject({
        query,
        partySize: 3,
        page: 2,
      });
    },
  );
  it("preserves the public consult selection and drops private or redirect fields", () => {
    const id = "20000000-0000-4000-8000-000000000001";
    const result = resolveLoginRedirect(
      `/consult?tarotistId=${id}&date=2026-11-10&time=14%3A30&partySize=3&query=%EA%B3%B5%EA%B0%9C&page=2&searchGroup=counselors&homeRank=hot&memo=private&phone=private&redirectTo=https://outside.invalid`,
    );
    const url = new URL(result!, "https://local.invalid");
    expect(url.pathname).toBe("/consult");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tarotistId: id,
      date: "2026-11-10",
      time: "14:30",
      partySize: "3",
      query: "공개",
      page: "2",
      searchGroup: "counselors",
      homeRank: "hot",
    });
    expect(resolveLoginRedirect(`/consult?tarotistId=${id}`)).toBe(`/consult?tarotistId=${id}`);
  });

  it.each([
    "partySize=0",
    "partySize=-1",
    "partySize=1.5",
    "partySize=7",
    "partySize=word",
    "partySize=1.0",
    "partySize=1e0",
    "partySize=%223%22",
    "partySize=3&partySize=3",
    "partySize=2&partySize=4",
  ])("keeps invalid consult party selection visible after login: %s", (query) =>
    expect(resolveLoginRedirect(`/consult?${query}`)).toBe("/consult?partySize=invalid"),
  );

  it("does not accept duplicate counselor or private list context through login", () => {
    const id = "20000000-0000-4000-8000-000000000001";
    expect(
      resolveLoginRedirect(
        `/consult?tarotistId=${id}&tarotistId=${id}&partySize=2&returnTo=/admin&name=private`,
      ),
    ).toBe("/consult?partySize=2");
    expect(resolveLoginRedirect("//outside.invalid/consult?partySize=3")).toBeNull();
  });

  it("preserves a valid video-choice origin without answers or further redirects", () => {
    const video = "11111111-1111-4111-8111-111111111111",
      record = "22222222-2222-4222-8222-222222222222";
    expect(
      resolveLoginRedirect(
        `/play/forest-story?recordId=${record}&videoId=${video}&answers=0,1,2&result=private&redirectTo=https://outside.invalid`,
      ),
    ).toBe(`/play/forest-story?videoId=${video}&recordId=${record}`);
    expect(resolveLoginRedirect(`/play/2048?videoId=${video}`)).toBeNull();
    expect(resolveLoginRedirect(`/play/forest-story?videoId=${video}&videoId=${video}`)).toBeNull();
    expect(resolveLoginRedirect("/play/forest-story?videoId=invalid")).toBeNull();
  });
  it.each(["hot", "top"])("retains the strict home rank %s through detail login", (kind) => {
    const detail = "/counselors/11111111-1111-4111-8111-111111111111";
    expect(resolveLoginRedirect(`${detail}?homeRank=${kind}`)).toBe(`${detail}?homeRank=${kind}`);
  });
  it.each([
    "homeRank=HOT",
    "homeRank=https://untrusted.invalid",
    "homeRank=hot&homeRank=top",
    "homeRank=%2F%2Funtrusted.invalid",
  ])("drops unsupported or ambiguous home rank metadata: %s", (query) => {
    const detail = "/counselors/11111111-1111-4111-8111-111111111111";
    expect(resolveLoginRedirect(`${detail}?query=sample&${query}`)).toBe(`${detail}?query=sample`);
  });
  it.each([
    "/counselors?query=%ED%95%A9%EC%84%B1&region=Seoul",
    "/counselors/11111111-1111-4111-8111-111111111111",
    "/support/11111111-1111-4111-8111-111111111111",
    "/booking/11111111-1111-4111-8111-111111111111",
    "/counselor-profile?counselorId=11111111-1111-4111-8111-111111111111",
    "/support",
    "/help",
    "/counselor-guide",
    "/notices",
    "/policies",
    "/admin/support",
    "/admin/support-content",
    "/account-settings",
    "/admin/account-requests",
    "/counselor-apply",
    "/admin/onboarding",
    "/news",
    "/counselor-news",
    "/subscriptions",
    "/trial-deals",
    "/trial-deals/mine",
    "/trial-deals/11111111-1111-4111-8111-111111111111",
    "/counselor-trial-deals",
    "/counselor-alerts",
    "/question-requests",
    "/audio-notes?bookingId=11111111-1111-4111-8111-111111111111",
    "/events",
    "/admin/events",
    "/coupon-quotes",
    "/admin/counselor-coupons",
    "/events/11111111-1111-4111-8111-111111111111",
    "/admin/question-requests",
    "/settlements?month=2026-10",
    "/admin/settlements?month=2026-10",
    "/counselor-events/11111111-1111-4111-8111-111111111111",
    "/admin/news",
    "/admin/inquiry-reports",
    "/messages?counselorId=11111111-1111-4111-8111-111111111111",
    "/news/11111111-1111-4111-8111-111111111111",
    "/messages/11111111-1111-4111-8111-111111111111",
    "/messages?query=%ED%95%A9%EC%84%B1%2F%EC%83%81%EB%8C%80&status=confirmed&page=2&position=628",
    "/messages/11111111-1111-4111-8111-111111111111?query=%ED%95%A9%EC%84%B1%2F%EC%83%81%EB%8C%80&status=confirmed&page=2&position=628",
    "/reviews",
    "/my-reviews",
    "/community?scope=mine",
    "/community/write?postId=11111111-1111-4111-8111-111111111111",
    "/community/post/11111111-1111-4111-8111-111111111111",
    "/questions?scope=mine",
    "/questions/write",
    "/questions/11111111-1111-4111-8111-111111111111",
    "/admin/community",
    "/admin/questions",
    "/benefits",
    "/benefits?view=coupons",
    "/gifts",
    "/videos",
    "/videos/history",
    "/videos/11111111-1111-4111-8111-111111111111",
    "/fortune?recordId=11111111-1111-4111-8111-111111111111",
    "/compatibility",
    "/admin/benefits",
    "/admin/benefit-gifts",
    "/admin/videos",
    "/play/relationship",
    "/play/relationship?from=home",
    "/play/forest-story?recordId=11111111-1111-4111-8111-111111111111",
    "/play/night-story",
    "/play/small-luck",
    "/play/tower",
    "/play/2048",
  ])("retains an internal destination without granting access: %s", (path) => {
    expect(resolveLoginRedirect(path)).toBe(path);
  });
  it("keeps only the single home origin on the relationship entry and leaves video returns intact", () => {
    const videoId = "11111111-1111-4111-8111-111111111111";
    expect(resolveLoginRedirect("/play/relationship?answer=private&from=home#result")).toBe(
      "/play/relationship?from=home",
    );
    expect(resolveLoginRedirect("/play/relationship?from=home&from=home")).toBe(
      "/play/relationship",
    );
    expect(resolveLoginRedirect("/play/night-story?from=home")).toBe("/play/night-story");
    expect(resolveLoginRedirect(`/play/relationship?from=home&videoId=${videoId}`)).toBe(
      `/play/relationship?videoId=${videoId}`,
    );
  });
  it.each([
    "https://untrusted.invalid/support",
    "//untrusted.invalid/support",
    "/\\untrusted.invalid",
    "/%2f%2funtrusted.invalid",
    "/support/%0aevil",
    "/api/public/auth/kakao/start",
    "/login?redirectTo=//untrusted.invalid",
    "/support/not-a-ticket",
    "/events/not-an-event",
    "/messages/not-a-room",
    "/counselor-events/not-an-event",
    "/counselor-events/%2e%2e/admin",
    "/subscriptions/unknown",
    "/settlements/unknown",
    "/news/not-a-post",
    "/questions/not-a-question",
    "/videos/not-a-video",
    "/videos/../api/internal/payments",
    "/play/unknown",
    "/play/%2e%2e/fortune",
    "/play/../fortune",
    "/play/.%2e/2048",
    "/play/forest-story/../night-story",
    "/community/post/not-a-post",
    "/counselors/../api/internal/payments",
  ])("rejects external, encoded, recursive or unsupported destinations: %s", (path) => {
    expect(resolveLoginRedirect(path)).toBeNull();
  });
  it("retains only a valid audio booking and drops additional redirect hops", () => {
    expect(resolveLoginRedirect("/audio-notes?bookingId=bad&redirectTo=/login")).toBe(
      "/audio-notes",
    );
    expect(
      resolveLoginRedirect(
        "/audio-notes?bookingId=11111111-1111-4111-8111-111111111111&redirectTo=https://untrusted.invalid#ignored",
      ),
    ).toBe("/audio-notes?bookingId=11111111-1111-4111-8111-111111111111");
  });
  it.each(["/help", "/counselor-guide"])(
    "preserves document search and page safely on %s",
    (base) => {
      expect(
        resolveLoginRedirect(
          base +
            "?query=sample&page=2&purpose=onboarding&open=11111111-1111-4111-8111-111111111111&redirectTo=https://untrusted.invalid#ignored",
        ),
      ).toBe(
        base + "?query=sample&page=2&purpose=onboarding&open=11111111-1111-4111-8111-111111111111",
      );
      expect(resolveLoginRedirect(base + "?page=-1&purpose=internal&open=invalid")).toBe(base);
    },
  );
  it.each(["/fortune", "/compatibility", "/play/forest-story"])(
    "retains only a valid saved record on %s",
    (base) => {
      expect(
        resolveLoginRedirect(base + "?recordId=not-a-uuid&redirectTo=https://untrusted.invalid"),
      ).toBe(base);
      expect(
        resolveLoginRedirect(
          base +
            "?recordId=11111111-1111-4111-8111-111111111111&redirectTo=https://untrusted.invalid#ignored",
        ),
      ).toBe(base + "?recordId=11111111-1111-4111-8111-111111111111");
    },
  );
});
// The private library and its return link use the same router search codec.
describe("owned review library returns", () => {
  it.each([
    [
      "?filter=hidden&page=2&userId=private&redirectTo=https://elsewhere.invalid#s",
      "?filter=hidden&page=2",
    ],
    ["?page=2&filter=followup", "?filter=followup&page=2"],
    ["?filter=all&page=1", ""],
    ["?filter=hidden&filter=followup&page=3", "?page=3"],
    ["?filter=hidden&page=2&page=2", "?filter=hidden"],
    ["?filter=hidden&page=10000", "?filter=hidden&page=10000"],
    ["?filter=hidden&page=10001", "?filter=hidden"],
    ["?filter=hidden&page=-2", "?filter=hidden"],
    ["?filter=hidden&page=2.5", "?filter=hidden"],
    ["?filter=hidden&page=%5B2%5D", "?filter=hidden"],
    ["?filter=%5B%22hidden%22%5D&page=7", "?page=7"],
    ["?filter=other&page=3", "?page=3"],
    ["?filter=all&privateText=sensitive&bookingId=private", ""],
  ])("keeps only valid private list fields from %s", (input, expected) => {
    expect(resolveLoginRedirect("/my-reviews" + input)).toBe("/my-reviews" + expected);
  });
});
