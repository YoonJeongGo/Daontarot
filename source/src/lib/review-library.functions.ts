import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { counselorIdSchema } from "./catalog-input";
import { REVIEW_STYLES } from "./review-extensions.types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";
import {
  ownReviewQuery,
  reviewLibraryQuery,
  type OwnLibraryReview,
  type ReviewHighlightsData,
  type ReviewLibraryPage,
} from "./review-library.types";
type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};
async function invoke<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await (client as RpcClient).rpc(name, args);
  if (
    result.error ||
    result.data == null ||
    typeof result.data !== "object" ||
    Array.isArray(result.data)
  )
    throw new Error("후기를 불러오지 못했어요. 다시 시도해 주세요.");
  return result.data as T;
}
async function publicLibraryPage(
  client: unknown,
  query: z.infer<typeof reviewLibraryQuery>,
  size: number,
) {
  const featured = query.tarotistId && query.featured;
  const page = await invoke<ReviewLibraryPage>(
    client,
    featured ? "list_featured_review_page" : "list_review_library_v2",
    {
      _tarotist_id: query.tarotistId,
      _mode: query.mode,
      _concern: query.concern,
      _page: query.page,
      _size: size,
      _style: query.style,
      ...(featured ? { _review_id: featured } : {}),
    },
  );
  // A withdrawn profile and an active profile with no reviews both count as zero.
  if (query.tarotistId && page.styleCounts?.all === 0) {
    const profile = await invoke<{ id: string }>(client, "get_catalog_counselor", {
      _counselor_id: query.tarotistId,
    });
    if (profile.id !== query.tarotistId) throw new Error("공개된 선생님 소개를 확인하지 못했어요.");
  }
  return page;
}
export const getReviewLibraryFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => reviewLibraryQuery.parse(input))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return publicLibraryPage(publicSupabase(), data, 10);
  });

const reviewCount = z.number().int().nonnegative();
const countsSchema = z.object({
  all: reviewCount,
  styles: z.record(z.enum(REVIEW_STYLES), reviewCount),
});
export const getCounselorReviewStylesFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => counselorIdSchema.parse(input))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    const page = await publicLibraryPage(
      publicSupabase(),
      {
        tarotistId: data.counselorId,
        mode: "all",
        concern: "",
        style: "",
        page: 1,
      },
      1,
    );
    const counts = countsSchema.parse(page.styleCounts);
    if (counts.all !== page.total || REVIEW_STYLES.some((tag) => counts.styles[tag] > counts.all))
      throw new Error("후기 스타일을 확인하지 못했어요.");
    return counts;
  });
export const getReviewHighlightsFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) =>
    reviewLibraryQuery.pick({ tarotistId: true, concern: true }).parse(input),
  )
  .handler(async ({ data }): Promise<ReviewHighlightsData> => {
    const { publicSupabase } = await import("@/server/public-supabase");
    const client = publicSupabase();
    const [helpful, followups] = await Promise.all([
      invoke<ReviewLibraryPage>(client, "list_review_library", {
        _tarotist_id: data.tarotistId,
        _mode: "helpful",
        _concern: data.concern,
        _page: 1,
        _size: 1,
      }),
      invoke<ReviewLibraryPage>(client, "list_review_library", {
        _tarotist_id: data.tarotistId,
        _mode: "followup",
        _concern: data.concern,
        _page: 1,
        _size: 3,
      }),
    ]);
    return { helpful: helpful.items, followups: followups.items };
  });
const ownReviewRequest = ownReviewQuery.extend({ expectedActorId: z.string().uuid().optional() });
export const getMyReviewLibraryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => ownReviewRequest.parse(input))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    if (data.expectedActorId && data.expectedActorId !== context.userId)
      throw new Error(AUTHENTICATION_REQUIRED_MESSAGE);
    const result = await invoke<ReviewLibraryPage<OwnLibraryReview>>(
      context.supabase,
      "list_my_consultation_reviews",
      { _filter: data.filter, _page: data.page, _size: 10 },
    );
    if (
      result.page !== data.page ||
      result.size !== 10 ||
      !Number.isSafeInteger(result.total) ||
      result.total < 0 ||
      !Array.isArray(result.items)
    )
      throw new Error("후기를 불러오지 못했어요. 다시 시도해 주세요.");
    return { ...result, actorId: context.userId };
  });
