export const REVIEW_CONCERNS = ["연애", "직장", "금전", "가족", "인간관계", "기타"] as const;
export const REVIEW_STYLES = ["차분한", "직설적인", "공감하는", "구체적인"] as const;
export type ReviewConcern = (typeof REVIEW_CONCERNS)[number];
export type ReviewStyle = (typeof REVIEW_STYLES)[number];
export type ReviewExtensions = {
  concernTags: ReviewConcern[];
  styleTags: ReviewStyle[];
  followup: { body: string; createdAt: string; updatedAt: string } | null;
  helpfulCount: number;
  helpfulByMe: boolean;
};
export type ReviewExtensionEditor = ReviewExtensions & {
  reviewId: string;
  revision: number;
  canEdit: boolean;
  hidden: boolean;
};
