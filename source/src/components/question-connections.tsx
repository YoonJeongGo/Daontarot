import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "./ui/button";
import { SupportLoadState, supportPanel } from "./support-ui";
import { useCommunityLoad } from "@/lib/use-community-load";
import { getCounselorProfileFn } from "@/lib/catalog.functions";
import { getTarotistReviewsFn } from "@/lib/community.functions";
import { listQuestionsFn, questionLeadersFn } from "@/lib/questions.functions";
import { safeCounselorPhoto } from "@/lib/community-types";
import { questionReviewsHref } from "@/lib/question-review-navigation";

export function QuestionPopularPreview() {
  const [index, setIndex] = useState(0);
  const list = useServerFn(listQuestionsFn);
  const state = useCommunityLoad("qna:public-popular-preview", true, () =>
    list({
      data: { query: "", kind: "all", access: "public", scope: "all", sort: "popular", page: 1 },
    }),
  );
  const items =
    state.data?.items
      .filter(
        (q) =>
          q.visibility === "public" && !q.hidden && q.status !== "draft" && q.reactionCount > 0,
      )
      .slice(0, 5) ?? [];
  const current = Math.min(index, Math.max(0, items.length - 1));
  const question = items[current];
  return (
    <section aria-label="공감받은 질문" className={`${supportPanel} min-w-0`}>
      <h2 className="font-semibold">공감받은 질문</h2>
      <SupportLoadState {...state} />
      {question ? (
        <>
          <article
            data-testid="popular-question-card"
            className="space-y-2 min-w-0"
            aria-live="polite"
          >
            <a
              className="inline-flex min-h-11 max-w-full items-center break-words font-semibold underline"
              href={`/questions/${question.id}`}
            >
              {question.title}
            </a>
            <p className="line-clamp-3 break-words text-sm">{question.body}</p>
            <p className="text-sm text-muted-foreground">
              공감 {question.reactionCount} · 상담사 답변 {question.answerCount}
            </p>
          </article>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="outline"
              className="min-h-11"
              disabled={current === 0}
              onClick={() => setIndex(current - 1)}
            >
              이전 질문
            </Button>
            <span className="text-sm">
              {current + 1} / {items.length}
            </span>
            <Button
              variant="outline"
              className="min-h-11"
              disabled={current === items.length - 1}
              onClick={() => setIndex(current + 1)}
            >
              다음 질문
            </Button>
          </div>
        </>
      ) : state.data ? (
        <p className="text-sm">아직 공감을 받은 공개 질문이 없어요.</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        공감이 1개 이상인 공개 질문을 누적 공감순으로 최대 5개 보여드려요.
      </p>
    </section>
  );
}

export function QuestionCounselorPreview({
  counselorId,
  returnTo,
}: {
  counselorId: string;
  returnTo?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const profileFn = useServerFn(getCounselorProfileFn);
  const reviewsFn = useServerFn(getTarotistReviewsFn);
  const state = useCommunityLoad(`qna:counselor:${counselorId}`, expanded, async () => {
    const [profile, reviews, followups] = await Promise.all([
      profileFn({ data: { counselorId } }),
      reviewsFn({
        data: {
          tarotistId: counselorId,
          sort: "latest",
          page: 1,
          concern: "",
          style: "",
          followupOnly: false,
        },
      }),
      reviewsFn({
        data: {
          tarotistId: counselorId,
          sort: "followup",
          page: 1,
          concern: "",
          style: "",
          followupOnly: true,
        },
      }),
    ]);
    return { profile, reviews, followups };
  });
  const photo = safeCounselorPhoto(state.data?.profile.photoUrl);
  return (
    <div className="space-y-3">
      <Button variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "소개·후기 접기" : "상담사 소개·후기 보기"}
      </Button>
      {expanded && (
        <div className="space-y-3">
          <SupportLoadState {...state} />
          {state.data && (
            <>
              <div className="flex items-start gap-3">
                {photo && (
                  <img
                    src={photo}
                    alt={`${state.data.profile.name} 프로필`}
                    referrerPolicy="no-referrer"
                    className="h-16 w-16 shrink-0 rounded-full object-cover"
                  />
                )}
                <p className="whitespace-pre-wrap break-words">{state.data.profile.introduction}</p>
              </div>
              <h3 className="font-semibold">공개 후기 {state.data.reviews.stats.count}개</h3>
              <h4 className="text-sm font-semibold">일반 후기</h4>
              {state.data.reviews.items.length ? (
                state.data.reviews.items.slice(0, 3).map((review) => (
                  <blockquote className="rounded-md border p-3" key={review.id}>
                    <p>별점 {review.rating} / 5</p>
                    <p className="line-clamp-3 break-words">{review.body}</p>
                  </blockquote>
                ))
              ) : (
                <p>아직 공개된 후기가 없어요.</p>
              )}
              <a
                href={questionReviewsHref(counselorId, "all", returnTo)}
                className="inline-block min-h-11 py-2 underline"
              >
                일반 후기 전체보기
              </a>
              <h4 className="text-sm font-semibold">후속 후기</h4>
              {state.data.followups.items.some((review) => review.followup) ? (
                state.data.followups.items
                  .filter((review) => review.followup)
                  .slice(0, 3)
                  .map((review) => (
                    <blockquote className="rounded-md border p-3" key={review.id}>
                      <p className="line-clamp-3 whitespace-pre-wrap break-words">
                        {review.followup!.body}
                      </p>
                      <p className="mt-2 text-xs text-muted-foreground">
                        {new Date(review.followup!.createdAt).toLocaleDateString("ko-KR", {
                          timeZone: "Asia/Seoul",
                        })}
                      </p>
                    </blockquote>
                  ))
              ) : (
                <p>아직 공개된 후속 후기가 없어요.</p>
              )}
              <a
                href={questionReviewsHref(counselorId, "followup", returnTo)}
                className="inline-block min-h-11 py-2 underline"
              >
                후속 후기 전체보기
              </a>
              <a
                href={`/counselors/${counselorId}`}
                className="inline-block min-h-11 py-2 underline"
              >
                상담사 상세와 전체 후기
              </a>
            </>
          )}
        </div>
      )}
    </div>
  );
}
export function QuestionParticipationLeaders() {
  const [expanded, setExpanded] = useState(false);
  const list = useServerFn(questionLeadersFn);
  const state = useCommunityLoad("qna:participation-leaders", expanded, () => list());
  return (
    <section className={supportPanel}>
      <Button variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        답변 참여 명예의 전당 {expanded ? "접기" : "보기"}
      </Button>
      {expanded && (
        <>
          <p className="text-sm text-muted-foreground">
            최근 30일 동안 서로 다른 질문자 3명 이상에게 남긴 공개 답변을 셉니다. 답변 수, 질문자
            수, 최근 답변 시각 순으로 정렬하고 모두 같으면 등록 번호순입니다. 상담 실력을 평가하는
            순위가 아닙니다.
          </p>
          <SupportLoadState {...state} />
          {state.data?.items.length === 0 && <p>아직 집계 기준을 충족한 상담사가 없어요.</p>}
          <ol className="space-y-3">
            {state.data?.items.map((item) => (
              <li key={item.counselorId} className="rounded-lg border p-3">
                <a className="underline" href={`/counselors/${item.counselorId}`}>
                  {item.place}위 · {item.name}
                </a>
                <p>
                  {item.specialty} · 공개 답변 {item.answerCount}개 · 질문자 {item.authorCount}명
                </p>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
