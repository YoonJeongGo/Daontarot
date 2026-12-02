import type { PresenceState } from "./community-types";

// Daon design: only actually supported services can be advertised here.
// Booking is the existing scheduled consultation workflow; it does not claim
// integrated telephone, visit, paid chat, recording, or transcription support.
export const CATALOG_FIELDS = [{ value: "tarot", label: "타로" }] as const;
export const CATALOG_METHODS = [{ value: "booking", label: "예약 상담" }] as const;
export type CatalogField = "tarot";
export type CatalogMethod = "booking";
export type CatalogSort = "name" | "newest" | "price_asc" | "reviews" | "rating";
export type CatalogQuery = {
  /** URL-only personal selection. Never part of the public catalog RPC payload. */
  consulted?: boolean;
  query?: string;
  region?: string;
  concern?: string;
  field?: "all" | CatalogField;
  method?: "all" | CatalogMethod;
  online?: boolean;
  today?: boolean;
  noteSupport?: boolean;
  coupons?: boolean;
  sort?: CatalogSort;
  page?: number;
  size?: number;
};
export type CounselorCard = {
  id: string;
  name: string;
  title: string;
  specialty: string;
  photoUrl: string | null;
  price30min: number;
  region: string;
  fields: CatalogField[];
  methods: CatalogMethod[];
  concernTags: string[];
  styleTags: string[];
  presence: PresenceState;
  todayAvailable: boolean;
  noteSupport?: boolean;
  reviewCount: number;
  averageRating: number | null;
  createdAt: string;
  /** Undefined is an unverified legacy response, never a confirmed `none`. */
  vacation?: import("./catalog-vacation").CatalogVacation;
  trialFlash?: (import("./trial-flash").TrialFlashPublicSale & { serverTime: string }) | null;
  coupon?: import("./counselor-coupons").CouponOffer | null;
};
export type CatalogBlogLink = { id: string; revision: number; label: string; url: string };
export type CatalogManagedBlogLink = CatalogBlogLink & {
  hidden: boolean;
  moderationRevision: number;
};
export type CatalogBlogLinkInput = { id?: string; revision?: number; label: string; url: string };
export type CounselorProfile = CounselorCard & {
  venueNote?: string | null;
  introduction: string;
  cases: { title: string; body: string }[];
  blogLinks: CatalogBlogLink[];
  updatedAt: string | null;
};
export type CounselorPage = {
  noteFilterAvailable?: boolean;
  items: CounselorCard[];
  total: number;
  page: number;
  size: number;
  regions: string[];
  concerns: string[];
};
export type CounselorLibrary = {
  actorId: string;
  favorites: CounselorCard[];
  recentViews: { counselor: CounselorCard; viewedAt: string }[];
  recentSearches: { id: string; query: string; createdAt: string }[];
};
export type CatalogMutationResult = { actorId: string; changed: boolean };
export type CounselorProfileInput = {
  counselorId: string;
  revision: number;
  region: string;
  fields: CatalogField[];
  methods: CatalogMethod[];
  concernTags: string[];
  styleTags: string[];
  introduction: string;
  photoUrl: string;
  cases: { title: string; body: string }[];
  blogLinks: CatalogBlogLinkInput[];
};
export type CatalogManagement = {
  actorId: string;
  isAdmin: boolean;
  counselors: { id: string; name: string }[];
  selected:
    | (Omit<CounselorProfile, "blogLinks"> & {
        revision: number;
        noteListing?: { published: boolean; revision: number } | null;
        blogLinks: CatalogManagedBlogLink[];
      })
    | null;
};
