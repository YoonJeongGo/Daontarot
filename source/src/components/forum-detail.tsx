import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useForumLoad } from "@/lib/use-forum-load";
import { refreshCommunity } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { forumReaderReturn } from "@/lib/forum-editor-navigation";
import * as api from "@/lib/forum.functions";
import {
  forumBoards,
  forumTopics,
  forumDefaultSearch,
  type ForumSearch,
  type ForumComment,
} from "@/lib/forum";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { ForumFrame, ForumSignIn, ForumChoices } from "./forum-ui";
import { forumDate } from "@/lib/community-dates";

export function ForumDetailPage({
  postId,
  search = forumDefaultSearch,
}: {
  postId: string;
  search?: ForumSearch;
}) {
  const { user, loading, error } = useAuth();
  return (
    <ForumFrame title="커뮤니티">
      <Link className="underline" to="/community" search={search}>
        목록으로
      </Link>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        <ForumDetail
          key={`${postId}:${!error && user ? user.id : "guest"}`}
          ownerId={!error && user ? user.id : null}
          postId={postId}
          search={search}
        />
      )}
    </ForumFrame>
  );
}
function ForumDetail({
  ownerId,
  postId,
  search,
}: {
  ownerId: string | null;
  postId: string;
  search: ForumSearch;
}) {
  const [page, setPage] = useState(1);
  const [reply, setReply] = useState<ForumComment | null>(null);
  const [body, setBody] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const originalEdits = useRef<Record<string, string>>({});
  const unsavedComment = useUnsavedChanges(body);
  useUnsavedChanges(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(edits).filter(([id, value]) => value !== originalEdits.current[id]),
      ),
    ),
  );
  const publicGet = useServerFn(api.getForumFn);
  const signedGet = useServerFn(api.getSignedForumFn);
  const recordView = useServerFn(api.recordForumViewFn);
  const [countedView, setCountedView] = useState<{ id: string; count: number } | null>(null);
  const saveComment = useServerFn(api.saveForumCommentFn);
  const mutation = useSupportMutation(ownerId ?? "guest");
  const state = useForumLoad(`forum-detail:${postId}:${ownerId}:${page}`, true, () =>
    (ownerId ? signedGet : publicGet)({ data: { postId, page } }),
  );
  const viewedId = state.data?.post.id;
  useEffect(() => {
    if (!ownerId || !viewedId) return;
    let active = true;
    void recordView({ data: { postId: viewedId, page: 1 } })
      .then((result) => {
        if (active) setCountedView({ id: viewedId, count: result.viewCount });
      })
      .catch(() => {
        /* A count failure must not hide a readable post. */
      });
    return () => {
      active = false;
    };
  }, [ownerId, viewedId, recordView]);
  const input = useRef<HTMLTextAreaElement>(null);
  const updateComment = (comment: ForumComment, remove: boolean) => {
    if (remove && !window.confirm("댓글을 삭제할까요? 답글도 공개 목록에서 사라집니다.")) return;
    const data = {
      postId,
      commentId: comment.id,
      parentId: comment.parentId,
      body: remove ? "" : edits[comment.id],
      revision: comment.revision,
      delete: remove,
    };
    void mutation.run(
      `forum-comment:${comment.id}`,
      data,
      (requestId) => saveComment({ data: { ...data, requestId } }),
      () => {
        setEdits((old) => {
          const next = { ...old };
          delete next[comment.id];
          return next;
        });
        refreshCommunity(state.reload);
      },
    );
  };
  return (
    <>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <article className={supportPanel} data-testid="forum-post">
            <div className="flex flex-wrap justify-between gap-2 text-sm text-muted-foreground">
              <span>
                {forumBoards[state.data.post.board]} · {forumTopics[state.data.post.topic]}
              </span>
              <span>{forumDate(state.data.post.publishedAt ?? state.data.post.createdAt)}</span>
            </div>
            <h2 className="text-2xl font-semibold break-words">{state.data.post.title}</h2>
            <p className="text-sm">{state.data.post.alias}</p>
            <details className="text-sm text-muted-foreground">
              <summary className="min-h-11 cursor-pointer py-2">
                조회{" "}
                {Math.max(
                  state.data.post.viewCount ?? 0,
                  countedView?.id === postId ? countedView.count : 0,
                )}
              </summary>
              <p>
                로그인 회원의 조회를 글마다 하루 한 번 셉니다. 작성자와 비로그인 조회는 제외하며,
                날짜는 한국 시간 오전 9시에 바뀝니다. 고유 이용자 수가 아닙니다.
              </p>
            </details>
            <p className="whitespace-pre-wrap break-words" data-testid="forum-post-body">
              {state.data.post.body}
            </p>
            {state.data.post.board === "review" && (
              <p className="text-sm text-muted-foreground">회원이 직접 작성한 경험담입니다.</p>
            )}
            {state.data.post.canEdit && (
              <Link
                className="inline-block py-2 underline"
                to="/community/write"
                search={{ ...search, postId }}
              >
                수정
              </Link>
            )}
            {ownerId && (
              <ForumActions
                ownerId={ownerId}
                postId={postId}
                targetKind="post"
                targetId={postId}
                count={state.data.post.reactionCount}
                liked={state.data.post.liked}
                reload={state.reload}
              />
            )}
          </article>
          <section aria-labelledby="forum-comments">
            <h2 id="forum-comments" className="mb-3 text-lg font-semibold">
              댓글 {state.data.total}
            </h2>
            <ul className="space-y-3">
              {state.data.comments.map((comment) => (
                <li
                  key={comment.id}
                  className={`${supportPanel} ${comment.parentId ? "ml-4 sm:ml-8" : ""}`}
                  data-testid="forum-comment"
                >
                  <p className="text-sm text-muted-foreground">
                    {comment.parentId ? "↳ " : ""}
                    {comment.alias} · {forumDate(comment.createdAt)}
                  </p>
                  {edits[comment.id] === undefined ? (
                    <p className="whitespace-pre-wrap break-words">{comment.body}</p>
                  ) : (
                    <label className="block">
                      댓글 수정
                      <textarea
                        className={supportInput}
                        disabled={mutation.pending}
                        value={edits[comment.id]}
                        maxLength={2000}
                        onChange={(e) =>
                          setEdits((old) => ({ ...old, [comment.id]: e.target.value }))
                        }
                      />
                    </label>
                  )}
                  {ownerId && (
                    <div className="flex flex-wrap gap-2">
                      {!comment.parentId && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setReply(comment);
                            input.current?.focus();
                          }}
                        >
                          답글
                        </Button>
                      )}
                      {comment.canEdit &&
                        (edits[comment.id] === undefined ? (
                          <>
                            <Button
                              variant="ghost"
                              onClick={() => {
                                originalEdits.current[comment.id] = comment.body;
                                setEdits((old) => ({ ...old, [comment.id]: comment.body }));
                              }}
                            >
                              수정
                            </Button>
                            <Button
                              variant="ghost"
                              disabled={mutation.pending}
                              onClick={() => updateComment(comment, true)}
                            >
                              삭제
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              disabled={mutation.pending || !edits[comment.id].trim()}
                              onClick={() => updateComment(comment, false)}
                            >
                              수정 저장
                            </Button>
                            <Button
                              variant="ghost"
                              onClick={() => {
                                if (
                                  edits[comment.id] !== originalEdits.current[comment.id] &&
                                  !window.confirm("수정한 댓글을 버릴까요?")
                                )
                                  return;
                                setEdits((old) => {
                                  const next = { ...old };
                                  delete next[comment.id];
                                  return next;
                                });
                              }}
                            >
                              취소
                            </Button>
                          </>
                        ))}
                    </div>
                  )}
                  {ownerId && (
                    <ForumActions
                      ownerId={ownerId}
                      postId={postId}
                      targetKind="comment"
                      targetId={comment.id}
                      count={comment.reactionCount}
                      liked={comment.liked}
                      reload={state.reload}
                    />
                  )}
                </li>
              ))}
            </ul>
            {state.data.total === 0 && (
              <p className="py-4 text-muted-foreground">첫 댓글을 남겨보세요.</p>
            )}
            {state.data.total > 20 && <SupportPager {...state.data} onPage={setPage} />}
          </section>
        </>
      )}
      <SupportFeedback {...mutation} />
      {ownerId ? (
        <form
          className={supportPanel}
          onSubmit={(e) => {
            e.preventDefault();
            const data = {
              postId,
              commentId: null,
              parentId: reply?.id ?? null,
              body,
              revision: 0,
              delete: false,
            };
            void mutation.run(
              `forum-comment-new:${postId}`,
              data,
              (requestId) => saveComment({ data: { ...data, requestId } }),
              () => {
                unsavedComment.clear("");
                setBody("");
                setReply(null);
                refreshCommunity(state.reload);
              },
            );
          }}
        >
          {reply && (
            <div className="flex items-center justify-between gap-2">
              <p className="break-words">{reply.alias}님에게 답글</p>
              <Button type="button" variant="ghost" onClick={() => setReply(null)}>
                취소
              </Button>
            </div>
          )}
          <label className="block space-y-2">
            <span>{reply ? "답글" : "댓글"}</span>
            <textarea
              ref={input}
              disabled={mutation.pending}
              className={`${supportInput} min-h-24`}
              value={body}
              maxLength={2000}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <Button disabled={mutation.pending || !state.data || !body.trim()} type="submit">
            {reply ? "답글 등록" : "댓글 등록"}
          </Button>
        </form>
      ) : (
        <ForumSignIn redirectTo={forumReaderReturn(search, postId)} />
      )}
    </>
  );
}
function ForumActions({
  ownerId,
  postId,
  targetKind,
  targetId,
  liked,
  count,
  reload,
}: {
  ownerId: string;
  postId: string;
  targetKind: "post" | "comment";
  targetId: string;
  liked: boolean;
  count: number;
  reload: () => void;
}) {
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState<"privacy" | "abuse" | "spam" | "other">("privacy");
  const [detail, setDetail] = useState("");
  const [reported, setReported] = useState(false);
  const react = useServerFn(api.reactToForumFn);
  const report = useServerFn(api.reportForumFn);
  const mutation = useSupportMutation(ownerId);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          variant={liked ? "secondary" : "outline"}
          aria-pressed={liked}
          disabled={mutation.pending}
          onClick={() => {
            const data = { postId, targetKind, targetId, liked: !liked };
            void mutation.run(
              `forum-react:${targetId}`,
              data,
              (requestId) => react({ data: { ...data, requestId } }),
              () => refreshCommunity(reload),
            );
          }}
        >
          공감 {count}
          {liked ? " · 취소" : ""}
        </Button>
        <Button variant="ghost" aria-expanded={reporting} onClick={() => setReporting(!reporting)}>
          신고
        </Button>
      </div>
      {reporting && (
        <form
          className="space-y-3 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const data = { postId, targetKind, targetId, reason, detail };
            void mutation.run(
              `forum-report:${targetId}`,
              data,
              (requestId) => report({ data: { ...data, requestId } }),
              () => {
                setReported(true);
                setReporting(false);
                setDetail("");
              },
            );
          }}
        >
          <ForumChoices
            label="신고 이유"
            value={reason}
            options={{
              privacy: "개인정보 노출",
              abuse: "욕설·괴롭힘",
              spam: "광고·도배",
              other: "기타",
            }}
            onChange={(v) => setReason(v as typeof reason)}
          />
          <label className="block space-y-1">
            <span>신고 내용</span>
            <textarea
              className={supportInput}
              value={detail}
              minLength={5}
              maxLength={500}
              required
              onChange={(e) => setDetail(e.target.value)}
            />
          </label>
          <Button disabled={mutation.pending || detail.trim().length < 5}>신고 접수</Button>
        </form>
      )}
      {reported && (
        <p role="status" className="text-sm">
          신고를 접수했습니다.
        </p>
      )}
      <SupportFeedback error={mutation.error} />
    </div>
  );
}
