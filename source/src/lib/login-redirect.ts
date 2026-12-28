import { bookingDetailHref, bookingDetailOriginFromUrl } from "./booking-detail-origin";
import { parseSupportDocumentSearch, supportDocumentReturn } from "./support-document-navigation";
import { homeRankingKind } from "./community-types";
import { safePaymentHistoryReturn } from "./payment-history";
import { giftReturn, parseGiftSearch } from "./benefit-gifts";
import { benefitPointHref, benefitViewSearch, trialPassHref } from "./benefits";
import { availabilitySearch, safeCounselorBookingsReturn } from "./counselor-bookings";
import { parseCatalogLinkReportSearch } from "./catalog-link-navigation";
import { consultedCatalogReturn } from "./catalog-ui-state";
import {
  consultReturn,
  parseConsultSearch,
  parseReserveSearch,
  reserveReturn,
} from "./consult-navigation";
import { forumEditorNavigation, forumEditorReturn } from "./forum-editor-navigation";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";
import { parseSearchNavigation, unifiedSearchHref } from "./unified-search";
import { parseSupportTicketSearch, supportTicketReturn } from "./support-ticket-navigation";
import { fortuneReturn, parseFortuneSearch } from "./fortune-navigation";
import { ownReviewReturn, parseOwnReviewSearch } from "./review-library.types";

const LOGIN_RETURN_PATHS = new Set([
  "/",
  "/mypage",
  "/payments/history",
  "/account-settings",
  "/messages",
  "/news",
  "/reviews",
  "/my-reviews",
  "/community",
  "/community/write",
  "/questions",
  "/questions/write",
  "/predictions",
  "/wishes",
  "/play",
  "/play/relationship",
  "/play/forest-story",
  "/play/night-story",
  "/play/small-luck",
  "/play/tower",
  "/play/2048",
  "/benefits",
  "/gifts",
  "/videos",
  "/videos/history",
  "/fortune",
  "/compatibility",
  "/ai-conversations",
  "/counselor-news",
  "/subscriptions",
  "/trial-deals",
  "/trial-deals/mine",
  "/counselor-trial-deals",
  "/counselor-alerts",
  "/question-requests",
  "/audio-notes",
  "/events",
  "/admin/events",
  "/admin/event-invites",
  "/coupon-quotes",
  "/admin/counselor-coupons",
  "/admin/question-requests",
  "/settlements",
  "/admin/settlements",
  "/counselor-apply",
  "/tarot",
  "/consult",
  "/reserve",
  "/checkout",
  "/payments/checkout",
  "/tarotist-availability",
  "/counselors",
  "/search",
  "/counselor-profile",
  "/counselor-dashboard",
  "/instant",
  "/counselor-bookings",
  "/support",
  "/help",
  "/counselor-guide",
  "/notices",
  "/policies",
  "/ops/dashboard",
  "/admin",
  "/admin/content",
  "/admin/benefits",
  "/admin/benefit-gifts",
  "/admin/videos",
  "/admin/alert-history",
  "/admin/booking-cancel-events",
  "/admin/config-fallback-alerts",
  "/admin/customers",
  "/admin/kakao-errors",
  "/admin/operators",
  "/admin/payment-webhook-events",
  "/admin/security-access",
  "/admin/support",
  "/admin/support-content",
  "/admin/account-requests",
  "/admin/onboarding",
  "/admin/publication",
  "/admin/news",
  "/admin/community",
  "/admin/questions",
  "/admin/intent-moderation",
  "/admin/inquiry-reports",
  "/.lovable/oauth/consent",
]);

// API/dev/login endpoints cannot become a second redirect hop after login.
export function resolveLoginRedirect(value: string | null | undefined): string | null {
  if (!value) return "/mypage";
  if (
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    [...value].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    /%0[ad]/i.test(value) ||
    /%5c|%2f/i.test(value.split(/[?#]/, 1)[0]) ||
    /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(value.split(/[?#]/, 1)[0])
  )
    return null;
  const url = new URL(value, "https://login-return.invalid");
  if (url.origin !== "https://login-return.invalid") return null;
  const bookingScreen = /^\/(booking-change|consultation)\/[a-zA-Z0-9-]+$/.test(url.pathname);
  const detailScreen =
    /^\/(consult-room|booking|counselors|counselor-events|events|trial-deals|support|messages|news|questions|videos|community\/post)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      url.pathname,
    );
  if (!LOGIN_RETURN_PATHS.has(url.pathname) && !bookingScreen && !detailScreen) return null;
  if (url.pathname === "/mypage" && url.searchParams.has("view")) {
    const views = url.searchParams.getAll("view");
    if (views.length !== 1) return null;
    return views[0] === "favorites" ? "/mypage?view=favorites" : "/mypage";
  }
  if (url.pathname === "/support") {
    if (url.searchParams.getAll("topic").length > 1) return null;
    return supportTicketReturn(parseSupportTicketSearch(Object.fromEntries(url.searchParams)));
  }
  if (url.pathname === "/search") {
    if ([...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length > 1))
      return null;
    try {
      return unifiedSearchHref(parseSearchNavigation(Object.fromEntries(url.searchParams)));
    } catch {
      return null;
    }
  }
  if (url.pathname === "/community/write") {
    const raw = defaultParseSearch(url.search);
    const safe = forumEditorNavigation(raw);
    return forumEditorReturn(safe, safe.postId);
  }
  if (url.pathname === "/consult") {
    const raw = defaultParseSearch(url.search);
    return consultReturn(parseConsultSearch(raw, url.search));
  }
  if (url.pathname === "/reserve")
    return reserveReturn(parseReserveSearch(defaultParseSearch(url.search), url.search));
  if (url.pathname === "/counselors" && url.searchParams.has("consulted")) {
    const selected = url.searchParams.getAll("consulted");
    if (selected.length === 1 && selected[0] === "true") {
      try {
        return consultedCatalogReturn(Object.fromEntries(url.searchParams));
      } catch {
        return null;
      }
    }
    url.searchParams.delete("consulted");
  }
  if (url.pathname === "/payments/history") return safePaymentHistoryReturn(value) ?? null;
  if (url.pathname === "/counselor-bookings") return safeCounselorBookingsReturn(value) ?? null;
  if (url.pathname === "/instant") {
    const id = url.searchParams.get("counselorId");
    return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? "/instant?counselorId=" + id
      : "/instant";
  }
  if (url.pathname.startsWith("/consult-room/")) return url.pathname;
  if (url.pathname === "/tarotist-availability" || url.pathname === "/counselor-dashboard")
    return (
      url.pathname + defaultStringifySearch(availabilitySearch(defaultParseSearch(url.search)))
    );
  if (url.pathname.startsWith("/booking/")) {
    return bookingDetailHref(
      url.pathname.slice("/booking/".length),
      bookingDetailOriginFromUrl(url.searchParams),
    );
  }
  if (url.pathname.startsWith("/counselors/") && url.searchParams.has("homeRank")) {
    const kinds = url.searchParams.getAll("homeRank");
    const kind = kinds.length === 1 ? homeRankingKind(kinds[0]) : undefined;
    url.searchParams.delete("homeRank");
    if (kind) url.searchParams.set("homeRank", kind);
  }
  if (url.pathname.startsWith("/counselors/")) {
    const origins = url.searchParams.getAll("origin");
    url.searchParams.delete("origin");
    const ids = url.searchParams.getAll("reportLink"),
      revisions = url.searchParams.getAll("reportRevision");
    const report =
      ids.length === 1 && revisions.length <= 1
        ? parseCatalogLinkReportSearch({ reportLink: ids[0], reportRevision: revisions[0] })
        : {};
    if (origins.length === 1 && origins[0] === "passes") {
      const notes = url.searchParams.getAll("noteSupport");
      return (
        url.pathname +
        defaultStringifySearch({
          origin: "passes",
          ...(notes.length === 1 && notes[0] === "true" && { noteSupport: true }),
          ...report,
        })
      );
    }
    url.searchParams.delete("reportLink");
    url.searchParams.delete("reportRevision");
    if (report.reportLink) url.searchParams.set("reportLink", report.reportLink);
    if (report.reportRevision !== undefined)
      url.searchParams.set("reportRevision", String(report.reportRevision));
  }
  if (url.pathname === "/help" || url.pathname === "/counselor-guide") {
    return supportDocumentReturn(
      url.pathname,
      parseSupportDocumentSearch(Object.fromEntries(url.searchParams)),
    );
  }
  if (url.pathname === "/gifts") return giftReturn(parseGiftSearch(defaultParseSearch(url.search)));
  if (url.pathname === "/benefits") {
    if (url.searchParams.getAll("view").length > 1) return null;
    if (url.searchParams.get("view") === "points") {
      if (url.searchParams.getAll("page").length > 1) return null;
      const search = benefitViewSearch(Object.fromEntries(url.searchParams));
      return benefitPointHref(search.page ?? 1);
    }
    const view = benefitViewSearch(Object.fromEntries(url.searchParams)).view;
    if (view === "passes") {
      const notes = url.searchParams.getAll("noteSupport");
      return trialPassHref(notes.length === 1 && notes[0] === "true");
    }
    return view === "coupons" ? "/benefits?view=coupons" : "/benefits";
  }
  if (url.pathname.startsWith("/play/")) {
    const query = new URLSearchParams();
    const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const videoIds = url.searchParams.getAll("videoId");
    if (videoIds.length) {
      if (
        videoIds.length !== 1 ||
        !id.test(videoIds[0]) ||
        ![
          "/play/relationship",
          "/play/forest-story",
          "/play/night-story",
          "/play/small-luck",
        ].includes(url.pathname)
      )
        return null;
      query.set("videoId", videoIds[0]);
    }
    const records = url.searchParams.getAll("recordId");
    if (records.length === 1 && id.test(records[0])) query.set("recordId", records[0]);
    const origins = url.searchParams.getAll("from");
    if (
      url.pathname === "/play/relationship" &&
      !videoIds.length &&
      origins.length === 1 &&
      origins[0] === "home"
    )
      query.set("from", "home");
    return url.pathname + (query.size ? `?${query}` : "");
  }
  if (url.pathname === "/fortune") {
    return fortuneReturn(parseFortuneSearch(defaultParseSearch(url.search)));
  }
  if (url.pathname === "/my-reviews") {
    return ownReviewReturn(parseOwnReviewSearch(defaultParseSearch(url.search)));
  }
  if (url.pathname === "/compatibility") {
    const { recordId } = parseFortuneSearch(defaultParseSearch(url.search));
    return url.pathname + defaultStringifySearch({ recordId });
  }
  if (url.pathname === "/audio-notes") {
    const key = "bookingId";
    const recordId = url.searchParams.get(key);
    return (
      url.pathname +
      (recordId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId)
        ? `?${key}=${recordId}`
        : "")
    );
  }
  return `${url.pathname}${url.search}`;
}
