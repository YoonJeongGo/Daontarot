export type PresenceState = "online" | "away" | "offline";
import type { ReviewExtensions } from "./review-extensions.types";
export type ReviewSort = "latest" | "highest" | "lowest" | "helpful" | "followup";
export type PublicReview = {
  id: string;
  publicAlias: string;
  rating: number;
  body: string;
  createdAt: string;
  reply: string | null;
  repliedAt: string | null;
  consultationElapsed?: {
    basis: "elapsed_24h";
    reviewDays: number | null;
    followupDays: number | null;
  };
} & Partial<ReviewExtensions>;
export type ReviewPage = {
  items: PublicReview[];
  stats: { count: number; averageRating: number | null };
  distribution: { rating: number; count: number }[];
  page: number;
  size: number;
  matchingCount?: number;
};
export type OwnReview = {
  id: string;
  rating: number;
  body: string;
  hidden: boolean;
  reply?: string | null;
};
export type CounselorReview = PublicReview & {
  hidden: boolean;
  replyHistory: { body: string; createdAt: string }[];
};
export type ModerationReview = PublicReview & {
  hidden: boolean;
  hiddenReason: string | null;
  reports: { reason: string; detail: string; createdAt: string }[];
  audit: { action: string; reason: string | null; createdAt: string }[];
};
export type DiscoveryCounselor = {
  tarotistId: string;
  name: string;
  title?: string;
  specialty: string;
  photoUrl: string | null;
  presence: PresenceState;
  averageRating?: number | null;
  reviewCount?: number;
  rankingCustomers?: number;
  adjustedScore?: number | null;
  hotCustomers?: number;
  rank?: number;
  vacation?: import("./catalog-vacation").CatalogVacation;
};
export type DiscoverySnapshot = {
  items: DiscoveryCounselor[];
  generatedAt: string | null;
  stale: boolean;
  error: string | null;
};
export type Discovery = {
  hot: DiscoverySnapshot;
  top: DiscoverySnapshot;
  presence: DiscoveryCounselor[];
  policy: {
    version: string;
    hotDays: number;
    hotMinCustomers: number;
    hotRefreshSeconds: number;
    topRefreshSeconds: number;
    priorWeight: number;
    topMinCustomers: number;
    refreshMode: "on-read" | "scheduled-and-on-read";
  };
};
export type HomeRankingKind = "hot" | "top";
export const HOME_RANKINGS_ANCHOR = "home-rankings";
const rankingCounselorId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Navigation metadata only; it never changes ranking eligibility or RPC input. */
export function homeRankingKind(value: unknown): HomeRankingKind | undefined {
  return value === "hot" || value === "top" ? value : undefined;
}
export function homeRankingAnchor(kind: HomeRankingKind, counselorId?: string): string {
  const section = `home-ranking-${kind}`;
  return counselorId && rankingCounselorId.test(counselorId)
    ? `${section}-${counselorId.toLowerCase()}`
    : section;
}
export function resolveHomeRankingHash(hash: string): { target: string; fallback: string } | null {
  const value = hash.startsWith("#") ? hash.slice(1) : hash;
  if (value === HOME_RANKINGS_ANCHOR) return { target: value, fallback: value };
  const match = /^home-ranking-(hot|top)(?:-(.+))?$/.exec(value);
  if (!match || (match[2] !== undefined && !rankingCounselorId.test(match[2]))) return null;
  const kind = homeRankingKind(match[1])!;
  return { target: homeRankingAnchor(kind, match[2]), fallback: homeRankingAnchor(kind) };
}
export const presenceLabel: Record<PresenceState, string> = {
  online: "접속 중",
  away: "자리 비움",
  offline: "오프라인",
};

export function safeCounselorPhoto(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
