import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { withCatalogVacation } from "./catalog-vacation";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { reviewQuery, reviewQueryArgs } from "./review-extensions.functions";
import type {
  CounselorReview,
  Discovery,
  ModerationReview,
  OwnReview,
  ReviewPage,
} from "./community-types";

type RpcClient = {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};
async function rpc<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await (client as RpcClient).rpc(name, args);
  if (
    result.error ||
    result.data == null ||
    typeof result.data !== "object" ||
    Array.isArray(result.data)
  )
    throw new Error("요청을 처리하지 못했습니다. 권한과 상담 상태를 확인하고 다시 시도해주세요.");
  return result.data as T;
}
const bookingInput = z.object({ bookingId: z.string().uuid() });
const reviewInput = z.object({ reviewId: z.string().uuid() });
const counselorInput = z.object({ tarotistId: z.string().uuid() });

export const getTarotistReviewsFn = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => reviewQuery.parse(input))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return rpc<ReviewPage>(
      publicSupabase(),
      "list_tarotist_review_extensions",
      reviewQueryArgs(data),
    );
  });
export const getTarotistDiscoveryFn = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "no-store");
  const { publicSupabase } = await import("@/server/public-supabase");
  const result = await rpc<Discovery>(publicSupabase(), "get_tarotist_discovery");
  return {
    ...result,
    presence: result.presence.map(withCatalogVacation),
    hot: { ...result.hot, items: result.hot.items.map(withCatalogVacation) },
    top: { ...result.top, items: result.top.items.map(withCatalogVacation) },
  };
});
export const getMyBookingReviewFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => bookingInput.parse(input))
  .handler(({ data, context }) =>
    rpc<{ bookingId: string; review: OwnReview | null }>(
      context.supabase,
      "get_my_booking_review",
      { _booking_id: data.bookingId },
    ),
  );
export const saveBookingReviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    bookingInput
      .extend({ rating: z.number().int().min(1).max(5), body: z.string().max(1000) })
      .parse(input),
  )
  .handler(({ data, context }) =>
    rpc<OwnReview>(context.supabase, "save_booking_review", {
      _booking_id: data.bookingId,
      _rating: data.rating,
      _body: data.body,
    }),
  );
export const deleteBookingReviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => bookingInput.parse(input))
  .handler(({ data, context }) =>
    rpc<{ deleted: boolean }>(context.supabase, "delete_booking_review", {
      _booking_id: data.bookingId,
    }),
  );
export const replyToReviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    reviewInput
      .extend({
        body: z.string().trim().min(1).max(1000),
        expectedActorId: z.string().uuid().optional(),
      })
      .parse(input),
  )
  .handler(({ data, context }) => {
    if (data.expectedActorId && data.expectedActorId !== context.userId)
      throw new Error("로그인 상태를 다시 확인해주세요.");
    return rpc<{ saved: boolean }>(context.supabase, "reply_to_consultation_review", {
      _review_id: data.reviewId,
      _body: data.body,
    });
  });
export const reportReviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    reviewInput
      .extend({
        reason: z.enum(["privacy", "abuse", "spam", "other"]),
        detail: z.string().trim().min(5).max(500),
      })
      .parse(input),
  )
  .handler(({ data, context }) =>
    rpc<{ received: boolean; duplicate: boolean }>(context.supabase, "report_consultation_review", {
      _review_id: data.reviewId,
      _reason: data.reason,
      _detail: data.detail,
    }),
  );
export const moderateReviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    reviewInput
      .extend({ hidden: z.boolean(), reason: z.string().trim().min(5).max(500) })
      .parse(input),
  )
  .handler(({ data, context }) =>
    rpc<{ hidden: boolean }>(context.supabase, "moderate_consultation_review", {
      _review_id: data.reviewId,
      _hidden: data.hidden,
      _reason: data.reason,
    }),
  );
export const getCounselorReviewsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    counselorInput.extend({ page: z.number().int().min(1).max(10000).default(1) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const page = await rpc<{ items: CounselorReview[]; count: number }>(
      context.supabase,
      "list_counselor_reviews",
      {
        _tarotist_id: data.tarotistId,
        _page: data.page,
      },
    );
    return { ...page, actorId: context.userId };
  });
export const getReviewModerationFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ page: z.number().int().min(1).max(10000).default(1) }).parse(input),
  )
  .handler(({ data, context }) =>
    rpc<{ items: ModerationReview[]; canModerate: boolean }>(
      context.supabase,
      "list_review_moderation",
      { _page: data.page },
    ),
  );
export const getMyCommunityContextFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await (context.supabase as unknown as RpcClient).rpc(
      "get_my_community_context",
    );
    if (
      error ||
      (data !== null &&
        (typeof data !== "object" || Array.isArray(data) || !("tarotistId" in data)))
    )
      throw new Error("접속 상태 설정을 확인하지 못했습니다.");
    return data as { tarotistId: string; name: string; photoUrl: string | null } | null;
  });
export const heartbeatTarotistFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    counselorInput
      .extend({ sessionId: z.string().uuid(), state: z.enum(["online", "away"]) })
      .parse(input),
  )
  .handler(({ data, context }) =>
    rpc<{ state: "online" | "away"; heartbeatSeconds: number; expiresInSeconds: number }>(
      context.supabase,
      "heartbeat_tarotist_presence",
      {
        _session_id: data.sessionId,
        _tarotist_id: data.tarotistId,
        _state: data.state,
      },
    ),
  );
export const endTarotistPresenceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ sessionId: z.string().uuid() }).parse(input))
  .handler(({ data, context }) =>
    rpc<{ ended: boolean }>(context.supabase, "end_tarotist_presence", {
      _session_id: data.sessionId,
    }),
  );
export const completeConsultationFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => bookingInput.parse(input))
  .handler(({ data, context }) =>
    rpc<{ bookingId: string; status: "completed"; completedAt: string | null }>(
      context.supabase,
      "complete_booking_consultation",
      { _booking_id: data.bookingId },
    ),
  );
