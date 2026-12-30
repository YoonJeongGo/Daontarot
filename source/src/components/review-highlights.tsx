import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getReviewHighlightsFn } from "@/lib/review-library.functions";
import { reviewLibraryQuery, type LibraryReview } from "@/lib/review-library.types";
import { useCommunityLoad } from "@/lib/use-community-load";
import { ReviewExtensionText } from "./review-extension-panels";
import { SupportLoadState } from "./support-ui";
import { ReviewElapsed } from "./review-elapsed";

export function ReviewPreview({
  review,
  showCounselor = true,
  selected = false,
}: {
  review: LibraryReview;
  showCounselor?: boolean;
  selected?: boolean;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selected) card.current?.focus();
  }, [selected, review.id]);
  return (
    <article
      ref={card}
      tabIndex={selected ? -1 : undefined}
      aria-label={selected ? "선택한 후기" : undefined}
      className="min-w-0 rounded-xl border border-border p-4 space-y-3"
      data-testid="review-library-card"
    >
      {showCounselor && (
        <Link
          to="/counselors/$tarotistId"
          params={{ tarotistId: review.tarotistId }}
          className="font-semibold underline break-words"
        >
          {review.tarotistName}
        </Link>
      )}
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span>{review.publicAlias}</span>
        <span className="text-gold" aria-label={`별점 5점 만점에 ${review.rating}점`}>
          ★ {review.rating} / 5
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        작성 {new Date(review.createdAt).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" })}
      </p>
      <ReviewElapsed value={review.consultationElapsed} kind="review" />
      {review.body.length > 220 ? (
        <details open={selected || undefined}>
          <summary className="cursor-pointer text-sm break-words">
            {review.body.slice(0, 180)}… <span className="underline">전체 읽기</span>
          </summary>
          <p className="whitespace-pre-wrap break-words pt-2 text-sm">{review.body}</p>
        </details>
      ) : (
        review.body && <p className="whitespace-pre-wrap break-words text-sm">{review.body}</p>
      )}
      {review.reply && (
        <blockquote className="border-l-2 border-gold/40 pl-3 text-sm">
          <strong>선생님 답글</strong>
          <p className="whitespace-pre-wrap break-words">{review.reply}</p>
        </blockquote>
      )}
      <ReviewExtensionText value={review} />
      <p className="text-xs text-muted-foreground">도움이 돼요 {review.helpfulCount ?? 0}</p>
    </article>
  );
}
export function ReviewHighlights({
  tarotistId,
  concern = "",
  profileReturn,
}: {
  tarotistId?: string;
  concern?: string;
  profileReturn?: string;
}) {
  const query = {
    tarotistId: reviewLibraryQuery.shape.tarotistId.catch(null).parse(tarotistId),
    concern: reviewLibraryQuery.shape.concern.catch("").parse(concern),
  };
  const get = useServerFn(getReviewHighlightsFn);
  const state = useCommunityLoad(`review-highlights:${JSON.stringify(query)}`, true, () =>
    get({ data: query }),
  );
  return (
    <section className="space-y-4" aria-label="후기 미리보기">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold">후기 둘러보기</h2>
        <Link
          to="/reviews"
          search={{
            ...query,
            mode: "all",
            page: 1,
            ...(profileReturn ? { profileReturn } : {}),
            ...(profileReturn && state.data?.helpful[0]
              ? { featured: state.data.helpful[0].id }
              : {}),
          }}
          className="inline-flex min-h-11 items-center text-sm underline"
        >
          전체보기
        </Link>
      </div>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          {state.data.helpful.length > 0 && (
            <div className="space-y-3">
              <h3 className="font-semibold">도움이 된 후기</h3>
              {state.data.helpful.map((review) => (
                <ReviewPreview key={review.id} review={review} showCounselor={!tarotistId} />
              ))}
            </div>
          )}
          {
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-semibold">최근 후속 후기</h3>
                <Link
                  to="/reviews"
                  search={{
                    ...query,
                    mode: "followup",
                    page: 1,
                    ...(profileReturn ? { profileReturn } : {}),
                  }}
                  className="min-h-11 py-2 text-sm underline"
                >
                  후속 후기 더보기
                </Link>
              </div>
              {state.data.followups.map((review) => (
                <ReviewPreview key={review.id} review={review} showCounselor={!tarotistId} />
              ))}
              {state.data.followups.length === 0 && (
                <p className="text-sm text-muted-foreground">아직 후속 후기가 없어요.</p>
              )}
            </div>
          }
          {!state.data.helpful.length && !state.data.followups.length && (
            <p className="text-sm text-muted-foreground">아직 모아 볼 후기가 없어요.</p>
          )}
        </>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">기준 보기</summary>
        <p className="mt-2">
          도움이 된 후기는 도움이 돼요를 1개 이상 받은 글 중 반응이 많은 순으로, 같은 수일 때는
          최신순으로 보여드려요. 후속 후기는 처음 작성한 날짜가 최근인 3개예요. 별점과 관계없이 같은
          기준을 적용해요.
        </p>
      </details>
    </section>
  );
}
