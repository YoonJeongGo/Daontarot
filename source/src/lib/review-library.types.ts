import { z } from "zod";
import { defaultStringifySearch } from "@tanstack/router-core";
import { REVIEW_CONCERNS, REVIEW_STYLES, type ReviewStyle } from "./review-extensions.types";
import type { PublicReview } from "./community-types";

export const reviewLibraryQuery = z
  .object({
    tarotistId: z.string().uuid().nullable().default(null),
    mode: z.enum(["all", "helpful", "followup"]).default("all"),
    concern: z.enum(["", ...REVIEW_CONCERNS]).default(""),
    style: z.enum(["", ...REVIEW_STYLES]).default(""),
    page: z.number().int().min(1).max(10000).default(1),
    featured: z.string().uuid().optional(),
  })
  .strict();
/** URL input is normalized field by field. An invalid/duplicate style must not
 * erase another valid filter. Direct server calls still use the strict schema. */
export function parseReviewLibrarySearch(raw: Record<string, unknown>) {
  const shape = reviewLibraryQuery.shape;
  const tarotistId = shape.tarotistId.catch(null).parse(raw.tarotistId);
  const featured = tarotistId && shape.featured.catch(undefined).parse(raw.featured);
  return {
    tarotistId,
    ...(featured ? { featured } : {}),
    mode: shape.mode.catch("all").parse(raw.mode),
    concern: shape.concern.catch("").parse(raw.concern),
    style: shape.style.catch("").parse(raw.style),
    page: shape.page.catch(1).parse(raw.page),
  };
}
export const OWN_REVIEW_MAX_PAGE = 10000;
export const ownReviewQuery = z
  .object({
    filter: z.enum(["all", "followup", "hidden"]).default("all"),
    page: z.number().int().min(1).max(OWN_REVIEW_MAX_PAGE).default(1),
  })
  .strict();
export type OwnReviewQuery = z.output<typeof ownReviewQuery>;

export function parseOwnReviewSearch(raw: Record<string, unknown>): OwnReviewQuery {
  const { filter, page } = ownReviewQuery.shape;
  return {
    filter: filter.catch("all").parse(raw.filter),
    page: page.catch(1).parse(raw.page),
  };
}

export function ownReviewUrlSearch({ filter, page }: OwnReviewQuery) {
  return { filter: filter === "all" ? undefined : filter, page: page === 1 ? undefined : page };
}

export function ownReviewReturn(query: OwnReviewQuery) {
  return "/my-reviews" + defaultStringifySearch(ownReviewUrlSearch(query));
}
export type ReviewSearch = z.input<typeof reviewLibraryQuery>;
export type LibraryReview = PublicReview & { tarotistId: string; tarotistName: string };
export type OwnLibraryReview = LibraryReview & {
  bookingId: string;
  tarotistActive: boolean;
  hidden: boolean;
  canEdit: boolean;
};
export type ReviewLibraryPage<T = LibraryReview> = {
  items: T[];
  total: number;
  page: number;
  size: number;
  /** Counts use all current filters except the selected style and pagination.
   * Optional because the existing private library/preview RPCs do not return it. */
  styleCounts?: { all: number; styles: Record<ReviewStyle, number> };
};
export type ReviewHighlightsData = { helpful: LibraryReview[]; followups: LibraryReview[] };
