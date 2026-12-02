import { useEffect, useId, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "./ui/button";
import { useAuth } from "@/lib/auth";
import type { PublicReview } from "@/lib/community-types";
import { ReviewElapsed } from "./review-elapsed";
import { announceCommunityChange, useCommunityLoad } from "@/lib/use-community-load";
import {
  deleteReviewFollowupFn,
  getReviewExtensionsFn,
  saveReviewFollowupFn,
  saveReviewMetadataFn,
  setReviewHelpfulFn,
} from "@/lib/review-extensions.functions";
import {
  REVIEW_CONCERNS,
  REVIEW_STYLES,
  type ReviewConcern,
  type ReviewStyle,
  type ReviewExtensionEditor,
  type ReviewExtensions,
} from "@/lib/review-extensions.types";

const field = "w-full rounded-lg border border-border bg-background p-3 text-sm";
function useActive() {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return active;
}
export function ReviewExtensionText({
  value,
}: {
  value: Partial<ReviewExtensions> & Pick<PublicReview, "consultationElapsed">;
}) {
  return (
    <div className="space-y-2">
      {(value.concernTags?.length ?? 0) + (value.styleTags?.length ?? 0) > 0 && (
        <p className="flex flex-wrap gap-2 text-xs" aria-label="후기 태그">
          {[...(value.concernTags ?? []), ...(value.styleTags ?? [])].map((tag) => (
            <span key={tag} className="rounded border px-2 py-1">
              {tag}
            </span>
          ))}
        </p>
      )}
      {value.followup && (
        <section aria-label="후속 후기" className="space-y-1 rounded-lg border border-gold/20 p-3">
          <strong className="text-sm">후속 후기 · 별점 추가 없음</strong>
          <p className="text-xs text-muted-foreground">
            후속 작성{" "}
            {new Date(value.followup.createdAt).toLocaleDateString("ko-KR", {
              timeZone: "Asia/Seoul",
            })}
          </p>
          {value.followup.updatedAt !== value.followup.createdAt && (
            <p className="text-xs text-muted-foreground">
              수정{" "}
              {new Date(value.followup.updatedAt).toLocaleDateString("ko-KR", {
                timeZone: "Asia/Seoul",
              })}
            </p>
          )}
          <ReviewElapsed value={value.consultationElapsed} kind="followup" />
          <p className="whitespace-pre-wrap break-words text-sm">{value.followup.body}</p>
        </section>
      )}
    </div>
  );
}
export function ReviewHelpful({
  reviewId,
  value,
}: {
  reviewId: string;
  value: Partial<ReviewExtensions>;
}) {
  const { user } = useAuth();
  return (
    <HelpfulAction
      key={`${user?.id ?? "anonymous"}:${reviewId}`}
      reviewId={reviewId}
      value={value}
      signedIn={!!user}
    />
  );
}
function HelpfulAction({
  reviewId,
  value,
  signedIn,
}: {
  reviewId: string;
  value: Partial<ReviewExtensions>;
  signedIn: boolean;
}) {
  const save = useServerFn(setReviewHelpfulFn),
    active = useActive(),
    locked = useRef(false);
  const [current, setCurrent] = useState(value),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => setCurrent(value), [value]);
  const submit = async () => {
    if (locked.current || !signedIn) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await save({ data: { reviewId, helpful: !current.helpfulByMe } });
      if (!active.current) return;
      setCurrent(saved);
      announceCommunityChange();
    } catch {
      if (active.current)
        setError(
          "공감을 저장하지 못했습니다. 본인 후기·담당 상담사 공감은 제한되며 로그인과 요청 한도를 확인해주세요.",
        );
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <Button
        variant="outlineGold"
        size="sm"
        aria-pressed={!!current.helpfulByMe}
        disabled={!signedIn || busy}
        onClick={() => void submit()}
        data-testid={`review-helpful-${reviewId}`}
      >
        {current.helpfulByMe ? "도움이 돼요 취소" : "도움이 돼요"} · {current.helpfulCount ?? 0}
      </Button>
      {!signedIn && (
        <p className="text-xs text-muted-foreground">로그인 후 도움이 돼요를 남길 수 있습니다.</p>
      )}
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
export function ReviewExtensionInspector({ reviewId }: { reviewId: string }) {
  const { user } = useAuth(),
    load = useServerFn(getReviewExtensionsFn);
  const result = useCommunityLoad(`review-inspection:${user?.id}:${reviewId}`, !!user, () =>
    load({ data: { reviewId } }),
  );
  return result.error ? (
    <p role="alert">후속 후기와 태그를 불러오지 못했습니다.</p>
  ) : result.data ? (
    <ReviewExtensionText value={result.data} />
  ) : null;
}
export function ReviewExtensionForm({ reviewId }: { reviewId: string }) {
  const { user } = useAuth();
  return user ? (
    <ExtensionForm key={`${user.id}:${reviewId}`} reviewId={reviewId} userId={user.id} />
  ) : null;
}
function ExtensionForm({ reviewId, userId }: { reviewId: string; userId: string }) {
  const load = useServerFn(getReviewExtensionsFn),
    saveTags = useServerFn(saveReviewMetadataFn),
    saveFollowup = useServerFn(saveReviewFollowupFn),
    deleteFollowup = useServerFn(deleteReviewFollowupFn);
  const active = useActive(),
    locked = useRef(false),
    id = useId();
  const result = useCommunityLoad(
    `review-editor:${userId}:${reviewId}`,
    true,
    () => load({ data: { reviewId } }),
    false,
  );
  const [saved, setSaved] = useState<ReviewExtensionEditor | null>(null),
    [concerns, setConcerns] = useState<ReviewConcern[]>([]),
    [styles, setStyles] = useState<ReviewStyle[]>([]),
    [body, setBody] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (result.data) {
      setSaved(result.data);
      setConcerns(result.data.concernTags);
      setStyles(result.data.styleTags);
      setBody(result.data.followup?.body ?? "");
    }
  }, [result.data]);
  const mutate = async (action: "tags" | "followup" | "delete") => {
    if (locked.current || !saved?.canEdit) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const input = { reviewId, expectedRevision: saved.revision };
      if (action === "delete") {
        const outcome = await deleteFollowup({ data: input });
        if (!active.current) return;
        setSaved({ ...saved, followup: null, revision: outcome.revision });
        setBody("");
        setConfirmDelete(false);
        setMessage("후속 후기 본문을 삭제했습니다. 원래 별점과 후기는 유지됩니다.");
      } else {
        const outcome =
          action === "tags"
            ? await saveTags({ data: { ...input, concernTags: concerns, styleTags: styles } })
            : await saveFollowup({ data: { ...input, body } });
        if (!active.current) return;
        setSaved(outcome);
        if (action === "tags") {
          setConcerns(outcome.concernTags);
          setStyles(outcome.styleTags);
        } else setBody(outcome.followup?.body ?? "");
        setMessage(
          action === "tags"
            ? "후기 태그를 저장했습니다."
            : "후속 후기를 저장했습니다. 기존 별점과 후기 수는 늘어나지 않습니다.",
        );
      }
      announceCommunityChange();
    } catch {
      if (active.current)
        setError(
          "저장하지 못했습니다. 입력은 유지했습니다. 다른 창에서 수정했거나 권한·요청 한도가 바뀌었다면 최신 저장본을 확인해주세요.",
        );
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  if (result.loading) return <p role="status">후속 후기를 불러오는 중이에요.</p>;
  if (result.error)
    return (
      <div role="alert">
        <p>후속 후기를 불러오지 못했어요.</p>
        <Button variant="ghost" size="sm" onClick={result.reload}>
          다시 불러오기
        </Button>
      </div>
    );
  if (!saved?.canEdit) return null;
  return (
    <section aria-label="후속 후기와 태그 관리" className="space-y-3 border-t border-border pt-4">
      <h3 className="font-semibold">후속 후기와 태그</h3>
      <fieldset disabled={busy}>
        <legend className="text-sm font-medium">고민 태그 (최대 3개)</legend>
        <div className="flex flex-wrap gap-3 py-2">
          {REVIEW_CONCERNS.map((tag) => (
            <label key={tag} className="text-sm">
              <input
                type="checkbox"
                checked={concerns.includes(tag)}
                disabled={!concerns.includes(tag) && concerns.length >= 3}
                onChange={(event) =>
                  setConcerns(
                    event.target.checked
                      ? [...concerns, tag]
                      : concerns.filter((value) => value !== tag),
                  )
                }
              />{" "}
              {tag}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={busy}>
        <legend className="text-sm font-medium">상담 스타일 (최대 3개)</legend>
        <div className="flex flex-wrap gap-3 py-2">
          {REVIEW_STYLES.map((tag) => (
            <label key={tag} className="text-sm">
              <input
                type="checkbox"
                checked={styles.includes(tag)}
                disabled={!styles.includes(tag) && styles.length >= 3}
                onChange={(event) =>
                  setStyles(
                    event.target.checked
                      ? [...styles, tag]
                      : styles.filter((value) => value !== tag),
                  )
                }
              />{" "}
              {tag}
            </label>
          ))}
        </div>
      </fieldset>
      <Button variant="outlineGold" size="sm" disabled={busy} onClick={() => void mutate("tags")}>
        태그 저장
      </Button>
      <label htmlFor={`${id}-followup`} className="block text-sm">
        후속 후기 (1~1,000자)
      </label>
      <p className="text-xs text-muted-foreground">
        상담 이후의 경험을 덧붙여 주세요. 별점은 추가되지 않아요.
      </p>
      <textarea
        id={`${id}-followup`}
        data-testid="review-followup-body"
        className={field}
        value={body}
        maxLength={1000}
        disabled={busy}
        onChange={(event) => setBody(event.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        실명·연락처·타인의 비공개 상담 내용을 적지 마세요.{" "}
        {saved.hidden ? "현재 숨김 상태는 후속 후기 저장으로 바뀌지 않습니다." : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="gold"
          size="sm"
          disabled={busy || !body.trim()}
          onClick={() => void mutate("followup")}
        >
          후속 후기 저장
        </Button>
        {saved.followup && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDelete(true)}>
            후속 후기 삭제
          </Button>
        )}
      </div>
      {confirmDelete && (
        <div role="alertdialog" aria-label="후속 후기 삭제 확인" className="space-y-2">
          <p>후속 후기 본문만 삭제할까요?</p>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => void mutate("delete")}
          >
            후속 후기 삭제 확인
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>
            취소
          </Button>
        </div>
      )}
      {error && (
        <div role="alert" className="space-y-2">
          <p>{error}</p>
          <Button
            variant="outlineGold"
            size="sm"
            onClick={() => {
              setError("");
              result.reload();
            }}
          >
            입력 대신 최신 저장본 불러오기
          </Button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
