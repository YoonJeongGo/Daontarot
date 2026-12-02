import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "@/lib/request-feedback";
import { getMyReviewLibraryFn, getReviewLibraryFn } from "@/lib/review-library.functions";
import type { OwnLibraryReview, OwnReviewQuery } from "@/lib/review-library.types";
import {
  OWN_REVIEW_MAX_PAGE,
  ownReviewReturn,
  reviewLibraryQuery,
} from "@/lib/review-library.types";
import type { z } from "zod";
import { REVIEW_CONCERNS, REVIEW_STYLES } from "@/lib/review-extensions.types";
import { announceCommunityChange, useCommunityLoad } from "@/lib/use-community-load";
import { deleteBookingReviewFn } from "@/lib/community.functions";
import { useSupportMutation } from "@/lib/support-client";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { SupportLoadState, SupportPager, SupportFeedback, supportInput } from "./support-ui";
import { ReviewPreview } from "./review-highlights";
import { BookingReviewEntry } from "./tarotist-reviews";
import { ReviewExtensionForm } from "./review-extension-panels";
import { questionReviewReturn } from "@/lib/question-review-navigation";

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-8">
        <h1 className="font-display text-2xl font-semibold">{title}</h1>
        <nav aria-label="후기 메뉴" className="flex flex-wrap gap-4 text-sm underline">
          <Link to="/reviews" search={{ tarotistId: null, mode: "all", concern: "", page: 1 }}>
            후기 모음
          </Link>
          <Link to="/my-reviews">내 후기</Link>
          <Link to="/mypage">마이페이지</Link>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
type Query = z.infer<typeof reviewLibraryQuery>;
function styleOptionLabel(label: string, count: unknown) {
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? `${label} (${count.toLocaleString("ko-KR")})`
    : label;
}
export function PublicReviewLibraryPage({
  query,
  onQuery,
  questionReturn,
  profileReturn,
}: {
  query: Query;
  onQuery: (query: Query, replace?: boolean) => void;
  questionReturn?: string;
  profileReturn?: string;
}) {
  const back = questionReviewReturn(questionReturn);
  const get = useServerFn(getReviewLibraryFn);
  const state = useCommunityLoad(`review-library:${JSON.stringify(query)}`, true, () =>
    get({ data: query }),
  );
  const changeQuery = (next: Query) => {
    const filters = { ...next };
    delete filters.featured;
    onQuery(filters);
  };
  useEffect(() => {
    const resolved = state.data;
    if (
      query.featured &&
      resolved &&
      !state.loading &&
      resolved.page !== query.page &&
      resolved.items.some((review) => review.id === query.featured)
    ) {
      onQuery({ ...query, page: resolved.page }, true);
    }
  }, [query, state.data, state.loading, onQuery]);
  return (
    <Frame title="후기 모음">
      {profileReturn && (
        <a
          href={query.featured ? profileReturn + "#reviews" : profileReturn}
          className="inline-block min-h-11 py-2 underline"
        >
          선생님 소개로 돌아가기
        </a>
      )}
      {back && (
        <a href={back} className="inline-block min-h-11 py-2 underline">
          질문으로 돌아가기
        </a>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          후기 보기
          <select
            className={supportInput}
            value={query.mode}
            onChange={(e) =>
              changeQuery({ ...query, mode: e.target.value as Query["mode"], page: 1 })
            }
          >
            <option value="all">전체 후기 · 최신순</option>
            <option value="helpful">도움이 된 후기</option>
            <option value="followup">후속 후기 · 최신순</option>
          </select>
        </label>
        <label>
          고민
          <select
            className={supportInput}
            value={query.concern}
            onChange={(e) =>
              changeQuery({ ...query, concern: e.target.value as Query["concern"], page: 1 })
            }
          >
            <option value="">전체 고민</option>
            {REVIEW_CONCERNS.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>
        <label>
          상담 스타일
          <select
            className={supportInput}
            value={query.style}
            onChange={(e) =>
              changeQuery({ ...query, style: e.target.value as Query["style"], page: 1 })
            }
          >
            <option value="">
              {styleOptionLabel("전체 스타일", state.data?.styleCounts?.all)}
            </option>
            {REVIEW_STYLES.map((tag) => (
              <option key={tag} value={tag}>
                {styleOptionLabel(tag, state.data?.styleCounts?.styles?.[tag])}
              </option>
            ))}
          </select>
        </label>
      </div>
      {query.tarotistId && (
        <Button
          variant="outline"
          onClick={() => changeQuery({ ...query, tarotistId: null, page: 1 })}
        >
          모든 선생님 후기
        </Button>
      )}
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <p className="text-sm">후기 {state.data.total}개</p>
          {query.featured && !state.data.items.some((review) => review.id === query.featured) && (
            <p role="status">선택한 후기를 현재 목록에서 볼 수 없어요.</p>
          )}
          <div className="space-y-4">
            {state.data.items.map((review) => (
              <ReviewPreview
                key={review.id}
                review={review}
                selected={review.id === query.featured}
              />
            ))}
          </div>
          {state.data.total === 0 && <p>조건에 맞는 후기가 없어요.</p>}
          {state.data.total > 10 && (
            <SupportPager
              {...state.data}
              maxPage={10000}
              onPage={(page) => changeQuery({ ...query, page })}
            />
          )}
        </>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">기준 보기</summary>
        <p className="mt-2">
          완료된 상담의 예약자가 남긴 후기예요. 도움이 된 후기는 도움이 돼요가 1개 이상인 글을 반응
          수, 작성일 순으로 보여드려요. 후속 후기는 처음 작성한 날짜순이에요. 낮은 별점도 같은
          기준을 적용해요.
        </p>
      </details>
    </Frame>
  );
}
type OwnReviewPageProps = {
  query: OwnReviewQuery;
  onQuery: (query: OwnReviewQuery, replace?: boolean) => void;
};

export function MyReviewLibraryPage({ query, onQuery }: OwnReviewPageProps) {
  const { user, loading, error } = useAuth();
  return (
    <Frame title="내 후기">
      {loading ? (
        <p role="status">로그인 확인 중이에요.</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : user ? (
        <OwnReviews key={user.id} ownerId={user.id} query={query} onQuery={onQuery} />
      ) : (
        <div className="space-y-3">
          <p>내 후기를 보려면 로그인해 주세요.</p>
          <Button asChild>
            <Link to="/login" search={{ redirectTo: ownReviewReturn(query) }}>
              로그인
            </Link>
          </Button>
        </div>
      )}
    </Frame>
  );
}
function OwnReviews({ ownerId, query, onQuery }: OwnReviewPageProps & { ownerId: string }) {
  const { filter, page } = query;
  const get = useServerFn(getMyReviewLibraryFn);
  const state = useCommunityLoad(
    `my-reviews:${ownerId}:${filter}:${page}`,
    true,
    async () => {
      const result = await get({ data: { filter, page, expectedActorId: ownerId } });
      if (result.actorId !== ownerId) throw new Error(AUTHENTICATION_REQUIRED_MESSAGE);
      return result;
    },
    true,
    true,
  );
  const outOfRange =
    state.data && page > Math.max(1, Math.ceil(state.data.total / state.data.size));
  return (
    <>
      <label className="block">
        후기 보기
        <select
          className={supportInput}
          value={filter}
          onChange={(e) => onQuery({ filter: e.target.value as typeof filter, page: 1 })}
        >
          <option value="all">전체</option>
          <option value="followup">후속 후기 있음</option>
          <option value="hidden">비공개</option>
        </select>
      </label>
      <SupportLoadState {...state} loginReturn={ownReviewReturn(query)} reauthenticate />
      {state.data && (
        <>
          <p className="text-sm">내 후기 {state.data.total}개</p>
          <div className="space-y-5">
            {state.data.items.map((review) => (
              <OwnReviewCard
                key={review.id}
                ownerId={ownerId}
                review={review}
                reload={state.reload}
              />
            ))}
          </div>
          {state.data.total === 0 && (
            <div className="space-y-3">
              <p>아직 해당하는 후기가 없어요.</p>
              <Link to="/mypage" className="underline">
                완료한 상담 보기
              </Link>
            </div>
          )}
          {outOfRange ? (
            !state.loading && (
              <div className="space-y-2">
                {state.data.total > 0 && <p>이 페이지에 후기가 없어요.</p>}
                <Button variant="outline" onClick={() => onQuery({ filter, page: 1 }, true)}>
                  첫 페이지로
                </Button>
              </div>
            )
          ) : state.data.total > state.data.size ? (
            <SupportPager
              {...state.data}
              maxPage={OWN_REVIEW_MAX_PAGE}
              onPage={(next) => onQuery({ filter, page: next })}
            />
          ) : null}
        </>
      )}
    </>
  );
}
function OwnReviewCard({
  ownerId,
  review,
  reload,
}: {
  ownerId: string;
  review: OwnLibraryReview;
  reload: () => void;
}) {
  const remove = useServerFn(deleteBookingReviewFn);
  const mutation = useSupportMutation(ownerId);
  const [confirm, setConfirm] = useState(false);
  return (
    <section className="space-y-3 min-w-0" data-testid="my-review-card">
      <p className="text-sm break-words">
        {review.tarotistName} ·{" "}
        {review.hidden
          ? "운영 검토로 비공개"
          : review.tarotistActive
            ? "공개"
            : "선생님 프로필 비공개"}{" "}
        · {review.followup ? "후속 후기 있음" : "일반 후기"}
      </p>
      <ReviewPreview review={review} showCounselor={review.tarotistActive} />
      {review.canEdit ? (
        <BookingReviewEntry bookingId={review.bookingId} />
      ) : (
        <>
          <ReviewExtensionForm reviewId={review.id} />
          <Button variant="ghost" onClick={() => setConfirm(true)}>
            후기 삭제
          </Button>
        </>
      )}
      {confirm && (
        <div
          role="alertdialog"
          aria-label="후기 삭제 확인"
          className="space-y-3 rounded-lg border p-3"
        >
          <p>
            후기·별점·답글·후속 후기·태그·반응을 삭제할까요? 중복 등록과 운영 검토에 필요한 최소
            기록은 남아요.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="destructive"
              disabled={mutation.pending}
              onClick={() =>
                void mutation.run(
                  "review-library-delete",
                  { bookingId: review.bookingId },
                  () => remove({ data: { bookingId: review.bookingId } }),
                  () => {
                    setConfirm(false);
                    announceCommunityChange();
                    reload();
                  },
                )
              }
            >
              삭제
            </Button>
            <Button variant="ghost" disabled={mutation.pending} onClick={() => setConfirm(false)}>
              취소
            </Button>
          </div>
        </div>
      )}
      <SupportFeedback {...mutation} />
    </section>
  );
}
