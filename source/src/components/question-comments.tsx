import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/question-comments.functions";
import type { QuestionComment } from "@/lib/question-comments";
import { questionDetailHref } from "@/lib/question-list-navigation";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

export function QuestionComments({
  questionId,
  ownerId,
  listSearch,
}: {
  questionId: string;
  ownerId: string | null;
  listSearch?: Record<string, unknown>;
}) {
  return (
    <Discussion
      key={`${questionId}:${ownerId ?? "guest"}`}
      questionId={questionId}
      ownerId={ownerId}
      loginReturnTo={questionDetailHref(questionId, listSearch)}
    />
  );
}
function Discussion({
  questionId,
  ownerId,
  loginReturnTo,
}: {
  questionId: string;
  ownerId: string | null;
  loginReturnTo: string;
}) {
  const [page, setPage] = useState(1);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const publicGet = useServerFn(api.getQuestionCommentsFn);
  const signedGet = useServerFn(api.getSignedQuestionCommentsFn);
  const state = useCommunityLoad(
    `question-comments:${questionId}:${ownerId}:${page}`,
    true,
    () => (ownerId ? signedGet : publicGet)({ data: { questionId, page } }),
    true,
    true,
  );
  const draft = (key: string, body: string | null) =>
    setDrafts((old) => {
      const next = { ...old };
      if (body === null) delete next[key];
      else next[key] = body;
      return next;
    });
  const changed = () => {
    announceCommunityChange();
    state.reload();
  };
  return (
    <section className="space-y-4" aria-label="질문 일반 댓글">
      <h2 className="text-lg font-semibold">일반 댓글 {state.data?.total ?? ""}</h2>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          {state.data.closed && (
            <p className="text-sm text-muted-foreground">
              마감된 질문이에요. 작성한 댓글은 삭제할 수 있어요.
            </p>
          )}
          {ownerId && state.data.canWrite && (
            <CommentForm
              questionId={questionId}
              ownerId={ownerId}
              draft={drafts.new}
              onDraft={(body) => draft("new", body)}
              changed={changed}
            />
          )}
          {!ownerId && (
            <p className="text-sm">
              댓글을 남기려면{" "}
              <a
                className="underline"
                href={`/login?${new URLSearchParams({ redirectTo: loginReturnTo })}`}
              >
                로그인
              </a>
              해 주세요.
            </p>
          )}
          {state.data.items.map((comment) => (
            <CommentRow
              key={`${comment.id}:${comment.revision}`}
              questionId={questionId}
              ownerId={ownerId}
              comment={comment}
              canWrite={state.data!.canWrite}
              changed={changed}
              draft={drafts[comment.id]}
              replyDraft={drafts[`reply:${comment.id}`]}
              onDraft={(body) => draft(comment.id, body)}
              onReply={(body) => draft(`reply:${comment.id}`, body)}
            />
          ))}
          {!state.data.total && (
            <p className="text-sm text-muted-foreground">아직 댓글이 없어요.</p>
          )}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </section>
  );
}
function CommentRow({
  questionId,
  ownerId,
  comment,
  canWrite,
  changed,
  draft,
  replyDraft,
  onDraft,
  onReply,
}: {
  questionId: string;
  ownerId: string | null;
  comment: QuestionComment;
  canWrite: boolean;
  changed: () => void;
  draft?: string;
  replyDraft?: string;
  onDraft: (value: string | null) => void;
  onReply: (value: string | null) => void;
}) {
  const [editing, setEditing] = useState(draft !== undefined);
  const [replying, setReplying] = useState(replyDraft !== undefined);
  const mutation = useSupportMutation(ownerId ?? "guest");
  const react = useServerFn(api.reactQuestionCommentFn);
  return (
    <article className={supportPanel} data-testid="question-comment">
      {comment.parentId && (
        <p className="text-xs text-muted-foreground">{comment.parentAlias}님의 댓글에 답글</p>
      )}
      <p className="text-sm">{comment.alias}</p>
      <p className="whitespace-pre-wrap break-words" data-testid="question-comment-body">
        {comment.body}
      </p>
      {ownerId ? (
        <Button
          type="button"
          variant="outline"
          data-testid="question-comment-reaction"
          aria-pressed={comment.liked}
          disabled={!canWrite || mutation.pending}
          onClick={() => {
            const payload = { questionId, commentId: comment.id, liked: !comment.liked };
            void mutation.run(
              "qna-comment-reaction",
              payload,
              (requestId) => react({ data: { ...payload, requestId } }),
              changed,
            );
          }}
        >
          {comment.liked ? "공감 취소" : "공감"} {comment.reactionCount}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">공감 {comment.reactionCount}</p>
      )}
      <SupportFeedback {...mutation} />
      {ownerId && (
        <>
          {comment.isOwner && (
            <>
              <Button variant="outline" onClick={() => setEditing((value) => !value)}>
                {canWrite ? "수정·삭제" : "삭제"}
              </Button>
              {editing && (
                <CommentForm
                  questionId={questionId}
                  ownerId={ownerId}
                  comment={comment}
                  parentId={comment.parentId}
                  draft={draft}
                  onDraft={onDraft}
                  changed={changed}
                  deleteOnly={!canWrite}
                />
              )}
            </>
          )}
          {!comment.parentId && canWrite && (
            <>
              <Button
                variant="outline"
                onClick={() => setReplying((value) => !value)}
                aria-expanded={replying}
              >
                답글
              </Button>
              {replying && (
                <CommentForm
                  questionId={questionId}
                  ownerId={ownerId}
                  parentId={comment.id}
                  draft={replyDraft}
                  onDraft={onReply}
                  changed={changed}
                />
              )}
            </>
          )}
        </>
      )}
    </article>
  );
}
function CommentForm({
  questionId,
  ownerId,
  comment,
  parentId = null,
  draft,
  onDraft,
  changed,
  deleteOnly = false,
}: {
  questionId: string;
  ownerId: string;
  comment?: QuestionComment;
  parentId?: string | null;
  draft?: string;
  onDraft: (value: string | null) => void;
  changed: () => void;
  deleteOnly?: boolean;
}) {
  const mutation = useSupportMutation(ownerId);
  const save = useServerFn(api.saveQuestionCommentFn);
  const body = draft ?? comment?.body ?? "";
  const submit = (remove: boolean) => {
    if (
      remove &&
      !window.confirm(
        parentId ? "이 답글을 삭제할까요?" : "댓글과 연결된 답글이 보이지 않게 됩니다. 삭제할까요?",
      )
    )
      return;
    const payload = {
      questionId,
      commentId: comment?.id ?? null,
      parentId,
      body: remove ? "" : body,
      revision: comment?.revision ?? 0,
      delete: remove,
    };
    void mutation.run(
      "qna-comment",
      payload,
      (requestId) => save({ data: { ...payload, requestId } }),
      () => {
        onDraft(null);
        changed();
      },
    );
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!deleteOnly) submit(false);
      }}
    >
      {!deleteOnly && (
        <label className="block">
          {parentId ? "답글" : "댓글"}
          <textarea
            data-testid={parentId ? "question-reply-input" : "question-comment-input"}
            className={supportInput}
            maxLength={2000}
            rows={3}
            value={body}
            disabled={mutation.pending}
            onChange={(event) => onDraft(event.target.value)}
          />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {!deleteOnly && (
          <Button
            data-testid={parentId ? "question-reply-save" : "question-comment-save"}
            disabled={mutation.pending || !body.trim()}
          >
            {parentId ? "답글 저장" : "댓글 저장"}
          </Button>
        )}
        {comment && (
          <Button
            type="button"
            variant="outline"
            disabled={mutation.pending}
            onClick={() => submit(true)}
          >
            {parentId ? "답글 삭제" : "댓글 삭제"}
          </Button>
        )}
      </div>
      <SupportFeedback {...mutation} />
    </form>
  );
}
