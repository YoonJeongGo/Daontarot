import { useCallback, useEffect, useRef, useState } from "react";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { refreshCommunity } from "@/lib/use-community-load";
import * as api from "@/lib/intents.functions";
import { type IntentDetail, intentTopics, type IntentComment } from "@/lib/intents";
import { Button } from "./ui/button";
import { IntentTime } from "./intent-time";
import { IntentShare } from "./intent-share";
import { IntentAuthor } from "./intent-author";
import { PredictionOpinions } from "./prediction-opinions";
import {
  IntentCommentEditor,
  type IntentCommentControl,
  type IntentCommentWork,
} from "./intent-comment-editor";
import { intentCommentNotices } from "@/lib/intent-comment-feedback";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "./ui/alert-dialog";
import { SupportFeedback, SupportPager, supportInput, supportPanel } from "./support-ui";
import { useIntentReturn } from "@/hooks/use-intent-return";
import { setIntentReaction } from "@/lib/intent-reaction";
import { IntentSignIn } from "./intent-ui";

export function IntentDetailView({
  owner,
  data,
  canWrite,
  reload,
  edit,
  back,
  page,
  suspended,
  checkingAccess,
  onAccessDenied,
  focusReadAction,
  focusComments,
}: {
  owner: string | null;
  data: IntentDetail;
  canWrite: boolean;
  reload: () => void;
  edit: () => void;
  back: () => void;
  page: (n: number) => void;
  suspended: boolean;
  checkingAccess: boolean;
  onAccessDenied: () => void;
  focusReadAction: () => void;
  focusComments: (heading: HTMLHeadingElement | null) => void;
}) {
  const p = data.post;
  const loginReturn = useIntentReturn(p.kind);
  const mutation = useSupportMutation(owner ?? "guest");
  const [report, setReport] = useState<{
    kind: "post" | "comment";
    id: string;
  } | null>(null);
  const [comment, setComment] = useState<{
    edit?: IntentComment;
    parent?: string;
  } | null>(null);
  const commentControl = useRef<IntentCommentControl | null>(null);
  const [commentWork, setCommentWork] = useState<IntentCommentWork>("idle");
  const commentPending = commentWork !== "idle";
  const [commentMessage, setCommentMessage] = useState<string | null>(null);
  const currentComment = comment?.edit
    ? data.comments.find((item) => item.id === comment.edit?.id)
    : undefined;
  const replyTarget = comment?.parent
    ? data.comments.find((item) => item.id === comment.parent)
    : undefined;
  const commentAccessLost = Boolean(
    (currentComment && !currentComment.canEdit) || (replyTarget && replyTarget.parentId),
  );
  useEffect(() => {
    if (comment && (!data.canInteract || commentAccessLost)) {
      setComment(null);
      setCommentMessage("이 댓글에는 지금 작성할 수 없어요.");
    }
  }, [comment, data.canInteract, commentAccessLost]);
  const registerComment = useCallback((control: IntentCommentControl | null) => {
    commentControl.current = control;
  }, []);
  const canTransitionComment = () =>
    !suspended && !mutation.pending && (commentControl.current?.confirmTransition() ?? true);
  const selectComment = (next: typeof comment) => {
    if (comment?.edit?.id === next?.edit?.id && comment?.parent === next?.parent) {
      commentControl.current?.focus();
      return;
    }
    if (!canTransitionComment()) return;
    setCommentMessage(null);
    setComment(next);
  };
  const [confirmation, setConfirmation] = useState<{
    title: string;
    description: string;
    action: () => void;
  } | null>(null);
  const updated = () => {
    refreshCommunity(reload);
  };
  const publish = (action: "publish" | "unpublish" | "delete") => {
    if (!canTransitionComment()) return;
    const prompt =
      action === "publish"
        ? p.visibility === "private"
          ? "나만 볼 수 있도록 저장할까요? 게시한 내용과 공개 범위는 바꿀 수 없어요."
          : "게시할까요? 게시한 내용과 대상 날짜는 바꿀 수 없어요."
        : action === "delete"
          ? "삭제할까요? 목록에서 더 이상 보이지 않아요."
          : "게시를 중단할까요? 다른 사람에게 보이지 않아요.";
    setConfirmation({
      title:
        action === "delete"
          ? "글 삭제"
          : action === "unpublish"
            ? "게시 중단"
            : p.visibility === "private"
              ? "나만 보기로 저장"
              : "공개하기",
      description: prompt,
      action: () =>
        void mutation.run(
          "intent-publish",
          { id: p.id, action, revision: p.revision },
          (requestId) =>
            api.intentPublishFn({
              data: { id: p.id, action, revision: p.revision, requestId },
            }),
          () => {
            updated();
            if (action === "delete") back();
          },
        ),
    });
  };
  const react = (targetKind: "post" | "comment", id: string, liked: boolean) =>
    setIntentReaction(mutation, owner, { postId: p.id, targetKind, targetId: id, liked }, updated);
  return (
    <>
      <SupportFeedback message={commentMessage} />
      <div hidden={suspended} inert={suspended || undefined} className="space-y-6">
        <SupportFeedback {...mutation} />
        <AlertDialog
          open={!!confirmation && !suspended}
          onOpenChange={(open) => {
            if (!open) setConfirmation(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>취소</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (!suspended && !commentPending && !mutation.pending) confirmation?.action();
                }}
              >
                {confirmation?.title}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <article className={supportPanel}>
          <p className="text-sm text-muted-foreground">
            <IntentAuthor
              counselorId={p.kind === "prediction" ? p.counselorId : null}
              alias={p.alias}
            />
            {" · "}
            {intentTopics[p.topic]}
            {" · "}
            <IntentTime value={p.firstPublishedAt ?? p.createdAt} />
            {p.targetDate && ` · 대상 ${p.targetDate}`}
          </p>
          <h2 className="break-words text-xl font-bold">{p.title}</h2>
          <p>
            {p.hidden
              ? "숨김"
              : p.publishedAt
                ? p.visibility === "private"
                  ? "나만 보기"
                  : "게시됨"
                : "초안"}
          </p>
          <p className="whitespace-pre-wrap break-words">{p.body}</p>
          <IntentShare key={p.id} post={p} />
          {p.firstPublishedAt && (
            <p className="text-sm text-muted-foreground">
              최초 게시 {new Date(p.firstPublishedAt).toLocaleString("ko-KR")} · 게시 후 내용 고정
            </p>
          )}
          {p.canEdit && (
            <div className="flex flex-wrap gap-2">
              {!p.contentLocked && (
                <Button
                  variant="outline"
                  onClick={edit}
                  disabled={!canWrite || commentPending || suspended}
                >
                  초안 수정
                </Button>
              )}
              <Button
                variant="gold"
                disabled={
                  mutation.pending ||
                  commentPending ||
                  suspended ||
                  (!p.publishedAt && (!canWrite || p.hidden))
                }
                onClick={() => publish(p.publishedAt ? "unpublish" : "publish")}
              >
                {p.publishedAt
                  ? "게시 중단"
                  : p.visibility === "private"
                    ? "나만 보기로 저장"
                    : "공개하기"}
              </Button>
              <Button
                variant="outline"
                disabled={mutation.pending || commentPending || suspended}
                onClick={() => publish("delete")}
              >
                삭제
              </Button>
            </div>
          )}
          {data.canInteract && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                aria-pressed={p.liked}
                disabled={mutation.pending}
                onClick={() => react("post", p.id, !p.liked)}
              >
                {p.kind === "wish" ? "응원" : "공감"} {p.reactionCount}
                {p.liked ? " 취소" : ""}
              </Button>
              {p.visibility === "public" && (
                <Button variant="ghost" onClick={() => setReport({ kind: "post", id: p.id })}>
                  글 신고
                </Button>
              )}
            </div>
          )}
          {data.versions.length > 0 && (
            <details>
              <summary className="cursor-pointer py-2">게시 이력</summary>
              {data.versions.map((v) => (
                <section key={v.revision} className="space-y-2 border-t py-3">
                  <p>
                    {new Date(v.publishedAt).toLocaleString("ko-KR")}
                    {v.targetDate && ` · 대상 ${v.targetDate}`}
                  </p>
                  <h3 className="font-semibold">{v.title}</h3>
                  <p className="whitespace-pre-wrap break-words">{v.body}</p>
                </section>
              ))}
            </details>
          )}
        </article>
        {p.kind === "prediction" && p.publishedAt && !p.hidden && (
          <PredictionOpinions
            loginReturn={loginReturn}
            key={`${owner ?? "public"}:${p.id}`}
            owner={owner}
            postId={p.id}
            suspended={suspended}
          />
        )}
        {report && owner && (
          <IntentReportForm
            key={report.id}
            owner={owner}
            postId={p.id}
            target={report}
            done={() => setReport(null)}
          />
        )}
        <section className="space-y-4">
          <h2
            ref={suspended ? undefined : focusComments}
            tabIndex={-1}
            className="text-xl font-bold"
          >
            댓글 {data.total}
          </h2>
          {!owner ? (
            <IntentSignIn kind={p.kind} />
          ) : data.canInteract && !commentAccessLost ? (
            <IntentCommentEditor
              key={`${owner}:${comment?.edit?.id ?? "new"}:${comment?.parent ?? "root"}`}
              owner={owner}
              postId={p.id}
              edit={comment?.edit}
              parent={comment?.parent}
              current={currentComment}
              targetAvailable={
                comment?.edit
                  ? !currentComment || currentComment.canEdit
                  : comment?.parent
                    ? !replyTarget || !replyTarget.parentId
                    : true
              }
              suspended={suspended}
              checkingAccess={checkingAccess}
              peerPending={mutation.pending}
              register={registerComment}
              onPendingChange={setCommentWork}
              onAccessDenied={onAccessDenied}
              focusReadAction={focusReadAction}
              loadLatest={async () => {
                const latest = await api.intentGetFn({ data: { id: p.id, page: data.page } });
                if (!latest.canInteract) throw new Error(intentCommentNotices.unavailable);
                return latest.comments.find((item) => item.id === comment?.edit?.id) ?? null;
              }}
              saved={() => {
                setCommentMessage("댓글을 저장했습니다.");
                setComment(null);
                updated();
              }}
              cancel={() => setComment(null)}
              leaveForList={back}
            />
          ) : (
            <p>지금은 댓글을 작성할 수 없어요.</p>
          )}
          {data.comments.map((c) => (
            <article key={c.id} className={`${supportPanel} ${c.parentId ? "ml-4" : ""}`}>
              <p className="text-sm text-muted-foreground">
                {c.alias}
                {c.parentId ? " · 답글" : ""}
              </p>
              <p className="whitespace-pre-wrap break-words">{c.body}</p>
              <div className="flex flex-wrap gap-2">
                {data.canInteract && (
                  <>
                    <Button
                      variant="outline"
                      aria-pressed={c.liked}
                      disabled={mutation.pending}
                      onClick={() => react("comment", c.id, !c.liked)}
                    >
                      공감 {c.reactionCount}
                      {c.liked ? " 취소" : ""}
                    </Button>
                    {!c.parentId && (
                      <Button
                        variant="outline"
                        disabled={commentPending || mutation.pending || suspended}
                        onClick={() => selectComment({ parent: c.id })}
                      >
                        답글
                      </Button>
                    )}
                    {p.visibility === "public" && (
                      <Button
                        variant="ghost"
                        onClick={() => setReport({ kind: "comment", id: c.id })}
                      >
                        댓글 신고
                      </Button>
                    )}
                  </>
                )}
                {c.canEdit && (
                  <>
                    <Button
                      variant="outline"
                      disabled={
                        !data.canInteract || commentPending || mutation.pending || suspended
                      }
                      onClick={() => selectComment({ edit: { ...c } })}
                    >
                      수정
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={mutation.pending || commentPending || suspended}
                      onClick={() => {
                        if (!canTransitionComment()) return;
                        setConfirmation({
                          title: "댓글 삭제",
                          description: "댓글을 삭제할까요? 답글도 목록에서 보이지 않아요.",
                          action: () =>
                            void mutation.run(
                              "intent-comment-delete",
                              c,
                              (requestId) =>
                                api.intentCommentFn({
                                  data: {
                                    postId: p.id,
                                    id: c.id,
                                    parentId: c.parentId,
                                    body: "",
                                    delete: true,
                                    revision: c.revision,
                                    requestId,
                                  },
                                }),
                              () => {
                                if (comment?.edit?.id === c.id || comment?.parent === c.id)
                                  setComment(null);
                                updated();
                              },
                            ),
                        });
                      }}
                    >
                      삭제
                    </Button>
                  </>
                )}
              </div>
            </article>
          ))}
          <SupportPager
            page={data.page}
            size={data.size}
            total={data.total}
            onPage={(next) => {
              // Router navigation already asks the active editor once. Do not add
              // a second discard prompt before that same navigation.
              if (commentWork !== "sending" && !suspended) page(next);
            }}
          />
        </section>
      </div>
    </>
  );
}
function IntentReportForm({
  owner,
  postId,
  target,
  done,
}: {
  owner: string;
  postId: string;
  target: { kind: "post" | "comment"; id: string };
  done: () => void;
}) {
  const [reason, setReason] = useState<"privacy" | "abuse" | "spam" | "other">("privacy"),
    [detail, setDetail] = useState("");
  const mutation = useSupportMutation(owner);
  const dirty = useUnsavedChanges(detail);
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        const input = {
          postId,
          targetKind: target.kind,
          targetId: target.id,
          reason,
          detail,
        };
        void mutation.run(
          "intent-report",
          input,
          (requestId) => api.intentReportFn({ data: { ...input, requestId } }),
          () => {
            dirty.clear();
            done();
          },
        );
      }}
    >
      <h2 className="font-semibold">신고하기</h2>
      <SupportFeedback {...mutation} />
      <label className="block">
        <span>신고 이유</span>
        <select
          className={supportInput}
          value={reason}
          onChange={(e) => setReason(e.target.value as typeof reason)}
        >
          <option value="privacy">개인정보</option>
          <option value="abuse">욕설·괴롭힘</option>
          <option value="spam">광고</option>
          <option value="other">기타</option>
        </select>
      </label>
      <label className="block">
        <span>신고 내용</span>
        <textarea
          required
          minLength={5}
          maxLength={500}
          className={supportInput}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
        />
      </label>
      <div className="flex gap-2">
        <Button disabled={mutation.pending || detail.trim().length < 5}>신고 접수</Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            if (dirty.confirmDiscard()) done();
          }}
        >
          취소
        </Button>
      </div>
    </form>
  );
}
