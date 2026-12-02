import { useEffect, useId, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { announceCommunityChange, useCommunityLoad } from "@/lib/use-community-load";
import { getAuthenticatedReviewPageFn } from "@/lib/review-extensions.functions";
import { REVIEW_CONCERNS, REVIEW_STYLES } from "@/lib/review-extensions.types";
import { ReviewHighlights } from "./review-highlights";
import { ReviewElapsed } from "./review-elapsed";
import {
  ReviewExtensionForm,
  ReviewExtensionInspector,
  ReviewExtensionText,
  ReviewHelpful,
} from "./review-extension-panels";
import {
  deleteBookingReviewFn,
  getCounselorReviewsFn,
  getMyBookingReviewFn,
  getReviewModerationFn,
  getTarotistReviewsFn,
  moderateReviewFn,
  replyToReviewFn,
  reportReviewFn,
  saveBookingReviewFn,
} from "@/lib/community.functions";
import type {
  CounselorReview,
  ModerationReview,
  OwnReview,
  PublicReview,
  ReviewSort,
} from "@/lib/community-types";

const fieldClass = "w-full rounded-lg border border-border bg-background p-3 text-sm";
const mutationError = "저장하지 못했습니다. 권한과 상담 상태를 확인하고 다시 시도해주세요.";
function Failure({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div role="alert" className="text-sm space-y-2">
      <p>{message}</p>
      {retry && (
        <Button variant="outlineGold" size="sm" onClick={retry}>
          다시 시도
        </Button>
      )}
    </div>
  );
}
function Pagination({
  page,
  total,
  setPage,
}: {
  page: number;
  total: number;
  setPage: (page: number) => void;
}) {
  return (
    <nav aria-label="후기 페이지" className="flex items-center gap-3">
      <Button
        variant="outlineGold"
        size="sm"
        disabled={page <= 1}
        onClick={() => setPage(page - 1)}
      >
        이전 후기
      </Button>
      <span>{page}페이지</span>
      <Button
        variant="outlineGold"
        size="sm"
        disabled={page * 10 >= total}
        onClick={() => setPage(page + 1)}
      >
        다음 후기
      </Button>
    </nav>
  );
}
function ReviewText({ review }: { review: PublicReview }) {
  return (
    <>
      <div className="flex flex-wrap justify-between gap-2">
        <p className="font-medium">{review.publicAlias}</p>
        <p aria-label={`별점 5점 만점에 ${review.rating}점`} className="text-gold">
          ★ {review.rating} / 5
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        작성 {new Date(review.createdAt).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" })}
      </p>
      <ReviewElapsed value={review.consultationElapsed} kind="review" />
      {review.body && <p className="whitespace-pre-wrap break-words text-sm">{review.body}</p>}
      {review.reply && (
        <blockquote className="border-l-2 border-gold/40 pl-3 text-sm whitespace-pre-wrap break-words">
          <strong>선생님 공식 답글</strong>
          <p>{review.reply}</p>
        </blockquote>
      )}
      <ReviewExtensionText value={review} />
    </>
  );
}
function ReportForm({ review, close }: { review: PublicReview; close: () => void }) {
  const report = useServerFn(reportReviewFn);
  const id = useId();
  const [reason, setReason] = useState<"privacy" | "abuse" | "spam" | "other">("privacy");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await report({ data: { reviewId: review.id, reason, detail } });
      setMessage(
        result.duplicate
          ? "이미 접수한 신고입니다."
          : "신고를 접수했습니다. 신고만으로 후기가 숨겨지지는 않습니다.",
      );
    } catch {
      setMessage("신고하지 못했습니다. 하루 5개 제한과 입력 내용을 확인해주세요.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 border border-border rounded-lg p-3">
      <p className="text-xs text-muted-foreground">
        낮은 별점이나 환불 요청은 신고 사유가 아닙니다. 개인정보·욕설·도배 등 구체적인 문제를
        알려주세요.
      </p>
      <label htmlFor={`${id}-reason`}>신고 사유</label>
      <select
        id={`${id}-reason`}
        className={fieldClass}
        value={reason}
        onChange={(event) => setReason(event.target.value as typeof reason)}
      >
        <option value="privacy">개인정보 노출</option>
        <option value="abuse">욕설·괴롭힘</option>
        <option value="spam">도배·광고</option>
        <option value="other">기타 문제</option>
      </select>
      <label htmlFor={`${id}-detail`}>구체적인 설명 (5~500자)</label>
      <textarea
        id={`${id}-detail`}
        className={fieldClass}
        value={detail}
        maxLength={500}
        onChange={(event) => setDetail(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outlineGold"
          disabled={busy || detail.trim().length < 5}
          onClick={() => void submit()}
        >
          신고 접수
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
          닫기
        </Button>
      </div>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
type PublicReviewsProps = { tarotistId: string; profileReturn?: string };
export function TarotistReviews({ tarotistId, profileReturn }: PublicReviewsProps) {
  const { user } = useAuth();
  return (
    <PublicReviews
      key={`${user?.id ?? "anonymous"}:${tarotistId}`}
      tarotistId={tarotistId}
      profileReturn={profileReturn}
    />
  );
}
function PublicReviews({ tarotistId, profileReturn }: PublicReviewsProps) {
  const { user } = useAuth();
  const load = useServerFn(getTarotistReviewsFn);
  const loadAuthenticated = useServerFn(getAuthenticatedReviewPageFn);
  const [sort, setSort] = useState<ReviewSort>("latest");
  const [page, setPage] = useState(1);
  const [concern, setConcern] = useState<(typeof REVIEW_CONCERNS)[number] | "">("");
  const [style, setStyle] = useState<(typeof REVIEW_STYLES)[number] | "">("");
  const [followupOnly, setFollowupOnly] = useState(false);
  const [reportId, setReportId] = useState<string | null>(null);
  const id = useId();
  const result = useCommunityLoad(
    `${user?.id ?? "anonymous"}:${tarotistId}:${sort}:${page}:${concern}:${style}:${followupOnly}`,
    true,
    () =>
      (user ? loadAuthenticated : load)({
        data: {
          tarotistId,
          sort,
          page,
          ...(concern ? { concern } : {}),
          ...(style ? { style } : {}),
          ...(followupOnly ? { followupOnly } : {}),
        },
      }),
  );
  return (
    <section
      className="my-8 rounded-2xl border border-gold/20 bg-card/30 p-5 space-y-4"
      aria-label="선생님 후기"
    >
      <ReviewHighlights tarotistId={tarotistId} concern={concern} profileReturn={profileReturn} />
      <h2 className="font-display text-xl font-semibold">전체 후기</h2>
      <label htmlFor={`${id}-sort`}>후기 정렬</label>
      <select
        id={`${id}-sort`}
        className={fieldClass}
        value={sort}
        onChange={(event) => {
          setSort(event.target.value as ReviewSort);
          setPage(1);
        }}
      >
        <option value="latest">최신순</option>
        <option value="highest">높은 별점순</option>
        <option value="lowest">낮은 별점순</option>
        <option value="helpful">도움이 돼요순</option>
        <option value="followup">후속 후기 최신순</option>
      </select>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          고민 태그 필터
          <select
            className={fieldClass}
            value={concern}
            onChange={(event) => {
              setConcern(event.target.value as typeof concern);
              setPage(1);
            }}
          >
            <option value="">전체 고민</option>
            {REVIEW_CONCERNS.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          상담 스타일 필터
          <select
            className={fieldClass}
            value={style}
            onChange={(event) => {
              setStyle(event.target.value as typeof style);
              setPage(1);
            }}
          >
            <option value="">전체 스타일</option>
            {REVIEW_STYLES.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={followupOnly}
          onChange={(event) => {
            setFollowupOnly(event.target.checked);
            setPage(1);
          }}
        />
        후속 후기가 있는 글만
      </label>
      {result.loading && <p role="status">후기를 불러오고 있어요.</p>}
      {result.error && <Failure message={result.error} retry={result.reload} />}
      {result.data && (
        <>
          <p className="font-medium">
            {result.data.stats.averageRating == null
              ? "아직 후기가 없습니다"
              : `평균 ${Number(result.data.stats.averageRating).toFixed(1)} / 5 · 후기 ${result.data.stats.count}개`}
          </p>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">별점 기준 보기</summary>
            <p className="mt-2">
              완료된 상담의 후기를 한 번씩 집계해요. 후속 후기와 도움이 돼요는 별점에 포함하지
              않아요.
            </p>
          </details>
          {result.data.matchingCount != null && (
            <p className="text-sm">조건에 맞는 후기 {result.data.matchingCount}개</p>
          )}
          {!!result.data.stats.count && (
            <ul className="flex flex-wrap gap-3 text-sm" aria-label="별점 분포">
              {result.data.distribution.map((item) => (
                <li key={item.rating}>
                  {item.rating}점 {item.count}개
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-3">
            {result.data.items.map((review) => (
              <article key={review.id} className="rounded-xl border border-border p-4 space-y-3">
                <ReviewText review={review} />
                <ReviewHelpful reviewId={review.id} value={review} />
                {user && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`${review.publicAlias} 후기 신고`}
                    onClick={() => setReportId(reportId === review.id ? null : review.id)}
                  >
                    신고
                  </Button>
                )}
                {user && reportId === review.id && (
                  <ReportForm
                    key={`${user.id}:${review.id}`}
                    review={review}
                    close={() => setReportId(null)}
                  />
                )}
              </article>
            ))}
          </div>
          {(result.data.matchingCount ?? result.data.stats.count) > 10 && (
            <Pagination
              page={page}
              total={result.data.matchingCount ?? result.data.stats.count}
              setPage={setPage}
            />
          )}
        </>
      )}
    </section>
  );
}

export function BookingReviewEntry({ bookingId }: { bookingId: string }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <div className="mt-3" data-testid={`booking-review-entry-${bookingId}`}>
      <Button variant="outlineGold" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        후기 작성·관리
      </Button>
      {open && (
        <BookingReviewEditor
          key={`${user.id}:${bookingId}`}
          bookingId={bookingId}
          userId={user.id}
        />
      )}
    </div>
  );
}
function BookingReviewEditor({ bookingId, userId }: { bookingId: string; userId: string }) {
  const load = useServerFn(getMyBookingReviewFn);
  const save = useServerFn(saveBookingReviewFn);
  const remove = useServerFn(deleteBookingReviewFn);
  const result = useCommunityLoad(
    `${userId}:${bookingId}`,
    true,
    () => load({ data: { bookingId } }),
    false,
  );
  const [existing, setExisting] = useState<OwnReview | null>(null);
  const [initialized, setInitialized] = useState<typeof result.data>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const id = useId();
  useEffect(() => {
    if (result.data) {
      setExisting(result.data.review);
      setRating(result.data.review?.rating ?? null);
      setBody(result.data.review?.body ?? "");
      setInitialized(result.data);
    }
  }, [result.data]);
  const submit = async () => {
    if (busy || rating == null) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const saved = await save({ data: { bookingId, rating, body } });
      setExisting(saved);
      setMessage("후기를 저장했습니다.");
      announceCommunityChange();
    } catch {
      setError(mutationError);
    } finally {
      setBusy(false);
    }
  };
  const deleteReview = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await remove({ data: { bookingId } });
      setExisting(null);
      setRating(null);
      setBody("");
      setConfirmDelete(false);
      setMessage("후기 내용과 별점을 삭제했습니다.");
      announceCommunityChange();
    } catch {
      setError(mutationError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 p-4 space-y-3 rounded-xl border border-gold/20">
      {(result.loading || (result.data && initialized !== result.data)) && (
        <p role="status">내 후기를 확인하고 있어요.</p>
      )}
      {result.error && (
        <Failure
          message="후기를 불러오지 못했습니다. 실제 완료된 본인 상담인지 확인해주세요."
          retry={result.reload}
        />
      )}
      {result.data && initialized === result.data && (
        <>
          <fieldset disabled={busy} className="space-y-2">
            <legend>별점 (필수)</legend>
            <div className="flex flex-wrap gap-3">
              {[1, 2, 3, 4, 5].map((value) => (
                <label key={value} className="flex items-center gap-1">
                  <input
                    type="radio"
                    name={`${id}-rating`}
                    value={value}
                    checked={rating === value}
                    onChange={() => setRating(value)}
                  />
                  {value}점
                </label>
              ))}
            </div>
          </fieldset>
          <label htmlFor={`${id}-body`}>상담 후기 (선택, 최대 1,000자)</label>
          <textarea
            id={`${id}-body`}
            aria-describedby={`${id}-privacy`}
            className={fieldClass}
            disabled={busy}
            maxLength={1000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
          <p className="text-xs text-muted-foreground" id={`${id}-privacy`}>
            실명·연락처·비공개 상담 내용을 적지 마세요. {body.length}/1,000자
          </p>
          {existing?.hidden && (
            <p className="text-sm">
              현재 운영 검토로 비공개 상태입니다. 수정·재등록만으로 공개 상태가 바뀌지는 않습니다.
            </p>
          )}
          <div className="flex gap-2 flex-wrap">
            <Button
              variant="gold"
              size="sm"
              disabled={busy || rating == null}
              onClick={() => void submit()}
            >
              {busy ? "처리 중" : "후기 저장"}
            </Button>
            {existing && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                후기 삭제
              </Button>
            )}
          </div>
          {confirmDelete && (
            <div
              role="alertdialog"
              aria-label="후기 삭제 확인"
              className="border border-destructive/40 rounded-lg p-3 space-y-2"
            >
              <p>
                후기 내용·별점·답글·후속 후기·태그·도움이 돼요를 삭제할까요? 중복 등록과 운영 검토
                우회 방지용 최소 기록은 남습니다.
              </p>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => void deleteReview()}
              >
                삭제 확인
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
              >
                삭제 취소
              </Button>
            </div>
          )}
          {existing && <ReviewExtensionForm reviewId={existing.id} />}
        </>
      )}
      {error && <Failure message={error} />}
      {message && <p role="status">{message}</p>}
    </div>
  );
}

export function TarotistReviewWorkspace({ tarotistId }: { tarotistId: string }) {
  const { user, loading } = useAuth();
  return user && !loading ? (
    <CounselorWorkspace
      key={`${user.id}:${tarotistId}`}
      actorId={user.id}
      tarotistId={tarotistId}
    />
  ) : null;
}
function CounselorWorkspace({ actorId, tarotistId }: { actorId: string; tarotistId: string }) {
  const load = useServerFn(getCounselorReviewsFn);
  const [page, setPage] = useState(1);
  const result = useCommunityLoad(
    `counselor:${actorId}:${tarotistId}:${page}`,
    true,
    async () => {
      const data = await load({ data: { tarotistId, page } });
      if (data.actorId !== actorId || !Array.isArray(data.items))
        throw new Error("Unavailable review list");
      return data;
    },
    true,
    true,
  );
  return (
    <section
      className="rounded-xl border border-gold/20 p-4 space-y-4"
      aria-label="내 상담 후기 답글"
    >
      <h2 className="font-semibold">내 상담 후기와 공식 답글</h2>
      <p className="text-sm text-muted-foreground">
        낮은 별점만으로 고객을 차단하거나 후기를 숨기지 마세요. 답글에 비공개 상담 내용을 적지
        마세요.
      </p>
      {result.loading && <p role="status">후기를 확인하고 있어요.</p>}
      {result.error && <Failure message={result.error} retry={result.reload} />}
      {result.data && (
        <>
          {!result.loading && !result.data.items.length && <p>아직 후기가 없습니다.</p>}
          {result.data.items.map((review) => (
            <ReplyEditor
              key={review.id}
              review={review}
              actorId={actorId}
              suspended={result.loading}
              onSaved={result.reload}
            />
          ))}
          {!result.loading && result.data.count > 10 && (
            <Pagination page={page} total={result.data.count} setPage={setPage} />
          )}
        </>
      )}
    </section>
  );
}
function ReplyEditor({
  review,
  actorId,
  suspended,
  onSaved,
}: {
  review: CounselorReview;
  actorId: string;
  suspended: boolean;
  onSaved: () => void;
}) {
  const reply = useServerFn(replyToReviewFn);
  const [draft, setDraft] = useState<{
    body: string;
    baseReply: string | null;
    baseDate: string | null;
  } | null>(null);
  const body = draft?.body ?? review.reply ?? "";
  const conflict =
    !!draft && (draft.baseReply !== review.reply || draft.baseDate !== review.repliedAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const submit = async () => {
    if (busy || suspended || conflict || !draft || !body.trim()) return;
    setBusy(true);
    setError("");
    try {
      await reply({ data: { reviewId: review.id, body, expectedActorId: actorId } });
      setDraft(null);
      announceCommunityChange();
      onSaved();
    } catch {
      setError(mutationError);
    } finally {
      setBusy(false);
    }
  };
  if (suspended) return null;
  return (
    <article className="border border-border rounded-lg p-4 space-y-3">
      <ReviewText review={review} />
      <ReviewExtensionInspector reviewId={review.id} />
      {review.hidden && <p>운영 검토로 비공개 중</p>}
      <label htmlFor={`${id}-reply`}>공식 답글 (1~1,000자)</label>
      <textarea
        id={`${id}-reply`}
        className={fieldClass}
        maxLength={1000}
        value={body}
        onChange={(event) => {
          const value = event.target.value;
          setDraft((previous) =>
            value === (review.reply ?? "")
              ? null
              : {
                  body: value,
                  baseReply: previous ? previous.baseReply : review.reply,
                  baseDate: previous ? previous.baseDate : review.repliedAt,
                },
          );
        }}
        disabled={busy}
      />
      <Button
        size="sm"
        variant="outlineGold"
        disabled={busy || conflict || !draft || !body.trim()}
        onClick={() => void submit()}
      >
        공식 답글 저장
      </Button>
      {conflict && (
        <div role="status">
          <p>작성 중에 저장된 답글이 바뀌었습니다.</p>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            최신 답글 불러오기
          </Button>
        </div>
      )}
      {error && <Failure message={error} />}
      {!!review.replyHistory.length && (
        <details>
          <summary>답글 수정 이력</summary>
          <ul className="space-y-2 text-sm">
            {review.replyHistory.map((item, index) => (
              <li key={`${item.createdAt}:${index}`}>
                <time>{new Date(item.createdAt).toLocaleString("ko-KR")}</time>
                <p className="whitespace-pre-wrap">{item.body}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
export function ReviewModerationPanel() {
  const { user } = useAuth();
  return user ? <ModerationWorkspace key={user.id} /> : null;
}
function ModerationWorkspace() {
  const load = useServerFn(getReviewModerationFn);
  const [page, setPage] = useState(1);
  const result = useCommunityLoad(`moderation:${page}`, true, () => load({ data: { page } }));
  return (
    <section className="rounded-xl border border-border p-4 space-y-4" aria-label="후기 신고 검토">
      <h2 className="font-semibold">후기 신고 검토</h2>
      <p className="text-sm text-muted-foreground">
        신고만으로 자동 숨김하지 않습니다. 낮은 별점·환불 요청·고객 차단은 삭제 사유가 아닙니다.
        별점 변경 권한은 없습니다.
      </p>
      {result.loading && <p role="status">검토 목록을 불러오고 있어요.</p>}
      {result.error && <Failure message={result.error} retry={result.reload} />}
      {result.data && (
        <>
          {!result.data.items.length && <p>검토할 신고가 없습니다.</p>}
          {result.data.items.map((review) => (
            <ModerationEditor
              key={review.id}
              review={review}
              canModerate={result.data!.canModerate}
              onSaved={result.reload}
            />
          ))}
          <div className="flex gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              이전 검토
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={result.data.items.length < 10}
              onClick={() => setPage(page + 1)}
            >
              다음 검토
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
function ModerationEditor({
  review,
  canModerate,
  onSaved,
}: {
  review: ModerationReview;
  canModerate: boolean;
  onSaved: () => void;
}) {
  const moderate = useServerFn(moderateReviewFn);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await moderate({ data: { reviewId: review.id, hidden: !review.hidden, reason } });
      announceCommunityChange();
      onSaved();
    } catch {
      setError(mutationError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="border border-border rounded-lg p-4 space-y-3">
      <ReviewText review={review} />
      <ReviewExtensionInspector reviewId={review.id} />
      <p>{review.hidden ? "현재 숨김" : "현재 공개"}</p>
      {review.hiddenReason && <p>숨김 사유: {review.hiddenReason}</p>}
      <ul className="text-sm space-y-2" aria-label="접수한 신고">
        {review.reports.map((item, index) => (
          <li key={index}>
            {item.reason}: {item.detail}
          </li>
        ))}
      </ul>
      {canModerate ? (
        <>
          <label htmlFor={`${id}-reason`}>처리 사유 (5~500자, 필수)</label>
          <textarea
            id={`${id}-reason`}
            className={fieldClass}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={busy}
          />
          <Button
            variant="outlineGold"
            size="sm"
            disabled={busy || reason.trim().length < 5}
            onClick={() => void submit()}
          >
            {review.hidden ? "공개 복원" : "사유를 기록하고 숨김"}
          </Button>
        </>
      ) : (
        <p className="text-sm">운영 열람자는 조회만 가능합니다.</p>
      )}
      {error && <Failure message={error} />}
      <details>
        <summary>처리 이력</summary>
        <ul className="text-xs space-y-2">
          {review.audit.map((entry, index) => (
            <li key={index}>
              {entry.action} · {new Date(entry.createdAt).toLocaleString("ko-KR")} ·{" "}
              {entry.reason ?? "사유 없음"}
            </li>
          ))}
        </ul>
      </details>
    </article>
  );
}
