import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { announceCommunityChange } from "@/lib/use-community-load";
import * as api from "@/lib/intents.functions";
import {
  intentFilterChange,
  intentListRequest,
  intentListReturn,
  intentPostSearch,
  intentSavedPostSearch,
  intentTopics,
  type IntentKind,
  type IntentSearch,
  type IntentPost,
  type IntentComment,
  type IntentReport,
} from "@/lib/intents";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { IntentTime } from "./intent-time";
import { IntentShare } from "./intent-share";
import { IntentAuthor } from "./intent-author";
import { PredictionOpinions, PredictionOpinionModeration } from "./prediction-opinions";
import {
  IntentCommentEditor,
  type IntentCommentControl,
  type IntentCommentWork,
} from "./intent-comment-editor";
import {
  classifyIntentCommentFailure,
  intentCommentNotices,
  safeIntentCommentError,
} from "@/lib/intent-comment-feedback";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "./ui/alert-dialog";
import {
  SupportFeedback,
  AuthConnectionRetry,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

const titleFor = (kind: IntentKind) => (kind === "prediction" ? "상담사 전망" : "소원 모음");

function setReaction(
  mutation: ReturnType<typeof useSupportMutation>,
  owner: string | null,
  postId: string,
  targetKind: "post" | "comment",
  targetId: string,
  liked: boolean,
  updated: () => void,
) {
  if (!owner) return;
  const payload = { postId, targetKind, targetId, liked };
  void mutation.run(
    "intent-react",
    payload,
    (requestId) => api.intentReactFn({ data: { ...payload, requestId, expectedActorId: owner } }),
    updated,
  );
}
const reportReasons: Record<string, string> = {
  privacy: "개인정보",
  abuse: "욕설·괴롭힘",
  spam: "광고",
  other: "기타",
};
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 pb-36">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function useIntentReturn(kind: IntentKind) {
  const listPath = kind === "prediction" ? "/predictions" : "/wishes";
  const currentPath = useRouterState({
    select: (state) =>
      state.location.pathname === listPath
        ? `${state.location.pathname}${state.location.searchStr}`
        : listPath,
  });
  return resolveLoginRedirect(currentPath) ?? listPath;
}
function SignIn({ kind }: { kind: IntentKind }) {
  const returnPath = useIntentReturn(kind);
  return (
    <p>
      <Link className="underline" to="/login" search={{ redirectTo: returnPath }}>
        로그인
      </Link>{" "}
      후 참여할 수 있어요.
    </p>
  );
}
function Topic({
  value,
  onChange,
  all = false,
}: {
  value: string;
  onChange: (value: string) => void;
  all?: boolean;
}) {
  return (
    <label className="space-y-1">
      <span>주제</span>
      <select className={supportInput} value={value} onChange={(e) => onChange(e.target.value)}>
        {all && <option value="all">전체</option>}
        {Object.entries(intentTopics).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
export function IntentPage({
  kind,
  search,
  onChange,
}: {
  kind: IntentKind;
  search: IntentSearch;
  onChange: (s: IntentSearch) => void;
}) {
  const { user, loading, error } = useAuth();
  const owner = error ? null : (user?.id ?? null);
  const publicList = search.scope === "all" && !search.write && !search.postId;
  return (
    <Frame title={titleFor(kind)}>
      {error && <AuthConnectionRetry message={error} />}
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        (!error || publicList) && (
          <IntentBody
            key={`${kind}:${owner ?? "guest"}`}
            kind={kind}
            owner={owner}
            search={search}
            onChange={onChange}
          />
        )
      )}
    </Frame>
  );
}
function IntentBody({
  kind,
  owner,
  search,
  onChange,
}: {
  kind: IntentKind;
  owner: string | null;
  search: IntentSearch;
  onChange: (s: IntentSearch) => void;
}) {
  const detailRead = useRef(0);
  const openCommentsFor = useRef<string | null>(null);
  const detailActions = useRef<HTMLDivElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const focusReadAction = useCallback(() => {
    const button = detailActions.current?.querySelector<HTMLButtonElement>("button");
    (button ?? listButton.current)?.focus({ preventScroll: true });
  }, []);
  const detailScope = `${owner}:${search.postId}:${search.page}`;
  const [verifiedDetail, setVerifiedDetail] = useState<{
    scope: string;
    data: Detail & { localReadId: number };
  } | null>(null);
  const [revokedRead, setRevokedRead] = useState(0);
  const context = useForumLoad(`intent-context:${kind}:${owner}`, !!owner, () =>
    api.intentContextFn({ data: { kind } }),
  );
  const detail = useForumLoad(
    `intent-get:${detailScope}`,
    !!search.postId,
    async () => {
      const localReadId = ++detailRead.current;
      const value = await (owner ? api.intentGetFn : api.intentPublicGetFn)({
        data: { id: search.postId!, page: search.page },
      });
      return { ...value, localReadId };
    },
    true,
    owner ? safeIntentCommentError : undefined,
  );
  const detailFailure = classifyIntentCommentFailure(detail.error);
  const accessDenied =
    detailFailure === "authentication" ||
    detailFailure === "forbidden" ||
    detailFailure === "unavailable";
  const availableDetail =
    detail.data && detail.data.localReadId > revokedRead
      ? detail.data
      : !accessDenied &&
          verifiedDetail?.scope === detailScope &&
          verifiedDetail.data.localReadId > revokedRead
        ? verifiedDetail.data
        : null;
  useEffect(() => {
    if (accessDenied) setVerifiedDetail(null);
    else if (
      detail.data &&
      !detail.loading &&
      !detail.error &&
      detail.data.localReadId > revokedRead
    )
      setVerifiedDetail({ scope: detailScope, data: detail.data });
  }, [detail.data, detail.loading, detail.error, detailScope, accessDenied, revokedRead]);
  const revokeDetail = () => {
    setRevokedRead(detailRead.current);
    setVerifiedDetail(null);
    detail.reload();
  };
  const back = () => {
    openCommentsFor.current = null;
    onChange(intentListReturn(search));
  };
  if (detail.data && detail.data.post.kind !== kind)
    return (
      <>
        <Button variant="outline" onClick={back}>
          목록으로
        </Button>
        <p>이 목록에서 볼 수 없는 글이에요.</p>
      </>
    );
  if (search.write)
    return (
      <>
        <Button variant="outline" onClick={back}>
          목록으로
        </Button>
        {owner ? (
          <>
            <SupportLoadState {...context} />
            {context.data?.canWrite ? (
              detail.data && !detail.data.post.canEdit ? (
                <p>내 글만 수정할 수 있어요.</p>
              ) : !search.postId || detail.data ? (
                <IntentEditor
                  key={`${owner}:${search.postId ?? "new"}`}
                  kind={kind}
                  owner={owner}
                  post={detail.data?.post}
                  saved={(id) => onChange(intentSavedPostSearch(search, id))}
                />
              ) : (
                <SupportLoadState {...detail} />
              )
            ) : (
              <p>지금은 새 글을 작성할 수 없어요.</p>
            )}
          </>
        ) : (
          <SignIn kind={kind} />
        )}
      </>
    );
  if (search.postId)
    return (
      <>
        <Button ref={listButton} variant="outline" onClick={back}>
          목록으로
        </Button>
        <div ref={detailActions}>
          <SupportLoadState
            {...detail}
            error={
              detail.error && detailFailure === "unknown"
                ? "글을 불러오지 못했어요. 다시 불러와 주세요."
                : detail.error
            }
          />
        </div>
        {availableDetail && !accessDenied && (
          <IntentDetailView
            key={`${owner}:${availableDetail.post.id}:${search.page}`}
            owner={owner}
            data={availableDetail}
            suspended={detail.loading || !!detail.error}
            checkingAccess={detail.loading}
            onAccessDenied={revokeDetail}
            focusReadAction={focusReadAction}
            focusComments={(heading) => {
              if (heading && openCommentsFor.current === availableDetail.post.id) {
                openCommentsFor.current = null;
                heading.focus();
              }
            }}
            canWrite={context.data?.canWrite ?? false}
            reload={detail.reload}
            edit={() => onChange({ ...search, write: true })}
            back={back}
            page={(page) => onChange({ ...search, page })}
          />
        )}
      </>
    );
  return (
    <IntentList
      kind={kind}
      owner={owner}
      search={search}
      canWrite={context.data?.canWrite ?? false}
      reactionsEnabled={context.data?.enabled === true && !context.loading && !context.error}
      openComments={(id) => {
        openCommentsFor.current = id;
        onChange(intentPostSearch(search, id));
      }}
      onChange={onChange}
    />
  );
}
function IntentList({
  kind,
  owner,
  search,
  canWrite,
  reactionsEnabled,
  openComments,
  onChange,
}: {
  kind: IntentKind;
  owner: string | null;
  search: IntentSearch;
  canWrite: boolean;
  reactionsEnabled: boolean;
  openComments: (id: string) => void;
  onChange: (s: IntentSearch) => void;
}) {
  const [query, setQuery] = useState(search.query);
  const reaction = useSupportMutation(owner ?? "guest");
  useEffect(() => setQuery(search.query), [search.query]);
  const list = useForumLoad(
    `intents:${owner}:${JSON.stringify(search)}`,
    search.scope === "all" || !!owner,
    () => (owner ? api.intentListFn : api.intentPublicListFn)({ data: intentListRequest(search) }),
  );
  const change = (patch: Partial<IntentSearch>) => onChange(intentFilterChange(search, patch));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="내 활동" className="flex flex-wrap gap-2">
          {(
            [
              ["all", "전체"],
              ["mine", "내 글"],
              ["participated", "응원한 글"],
            ] as const
          ).map(([scope, label]) => (
            <Button
              key={scope}
              variant={search.scope === scope ? "secondary" : "outline"}
              aria-pressed={search.scope === scope}
              onClick={() => change({ scope })}
            >
              {scope === "participated" && kind === "prediction" ? "공감한 글" : label}
            </Button>
          ))}
        </nav>
        {canWrite && (
          <Button variant="gold" onClick={() => change({ write: true })}>
            {kind === "prediction" ? "전망 쓰기" : "소원 쓰기"}
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {kind === "prediction"
          ? "상담사의 의견이며 결과를 보장하지 않아요."
          : "바라는 일을 적고 서로 응원해요."}
      </p>
      {!owner && <SignIn kind={kind} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <Topic
          all
          value={search.topic}
          onChange={(topic) => change({ topic: topic as IntentSearch["topic"] })}
        />
        {kind === "prediction" && (
          <label className="space-y-1">
            <span>대상 시기</span>
            <select
              className={supportInput}
              value={search.period}
              onChange={(e) => change({ period: e.target.value as IntentSearch["period"] })}
            >
              <option value="all">전체</option>
              <option value="future">오늘부터 (한국 시간)</option>
              <option value="past">지난 전망</option>
            </select>
          </label>
        )}
        <label className="space-y-1">
          <span>정렬</span>
          <select
            className={supportInput}
            value={search.sort}
            onChange={(e) => change({ sort: e.target.value as IntentSearch["sort"] })}
          >
            <option value="latest">최신순</option>
            <option value="popular">공감순</option>
            {kind === "prediction" && <option value="target">대상 날짜순</option>}
          </select>
        </label>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          change({ query: query.trim() });
        }}
      >
        <input
          aria-label={`${titleFor(kind)} 검색`}
          className={supportInput}
          value={query}
          maxLength={80}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="제목·내용 검색"
        />
        <Button type="submit" variant="outline">
          검색
        </Button>
      </form>
      <SupportLoadState {...list} />
      <SupportFeedback {...reaction} />
      {list.data?.items.length === 0 && <p>조건에 맞는 글이 없어요.</p>}
      {list.data?.items.map((p) => (
        <article key={p.id} className={supportPanel}>
          <p className="text-sm text-muted-foreground">
            {intentTopics[p.topic]} ·{" "}
            <IntentAuthor
              counselorId={p.kind === "prediction" ? p.counselorId : null}
              alias={p.alias}
            />
            {" · "}
            <IntentTime value={p.firstPublishedAt ?? p.createdAt} />
            {p.targetDate && ` · ${p.targetDate}`} ·{" "}
            {p.hidden
              ? "숨김"
              : p.publishedAt
                ? p.visibility === "private"
                  ? "나만 보기"
                  : "게시됨"
                : "초안"}
          </p>
          <button
            className="text-left text-lg font-semibold underline"
            onClick={() => onChange(intentPostSearch(search, p.id))}
          >
            {p.title}
          </button>
          <p className="line-clamp-2 whitespace-pre-wrap break-words">{p.body}</p>
          {kind === "prediction" && p.visibility === "public" && p.publishedAt && !p.hidden ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Button variant="outline" onClick={() => openComments(p.id)}>
                  댓글 {p.commentCount}
                </Button>
                {owner && reactionsEnabled ? (
                  <Button
                    variant="outline"
                    aria-pressed={p.liked}
                    disabled={list.loading || reaction.pending}
                    onClick={() =>
                      setReaction(
                        reaction,
                        owner,
                        p.id,
                        "post",
                        p.id,
                        !p.liked,
                        announceCommunityChange,
                      )
                    }
                  >
                    공감 {p.reactionCount}
                  </Button>
                ) : (
                  <span>공감 {p.reactionCount}</span>
                )}
              </div>
              <IntentShare post={p} />
            </>
          ) : (
            <p className="text-sm">
              댓글 {p.commentCount} · {kind === "wish" ? "응원" : "공감"} {p.reactionCount}
            </p>
          )}
        </article>
      ))}
      {list.data && (
        <SupportPager {...list.data} onPage={(page) => onChange({ ...search, page })} />
      )}
    </>
  );
}
function IntentEditor({
  kind,
  owner,
  post,
  saved,
}: {
  kind: IntentKind;
  owner: string;
  post?: IntentPost;
  saved: (id: string) => void;
}) {
  const [title, setTitle] = useState(post?.title ?? ""),
    [body, setBody] = useState(post?.body ?? ""),
    [topic, setTopic] = useState<IntentPost["topic"]>(post?.topic ?? "life"),
    [visibility, setVisibility] = useState<"public" | "private">(
      post?.visibility ?? (kind === "wish" ? "private" : "public"),
    ),
    [date, setDate] = useState(post?.targetDate ?? ""),
    [revision, setRevision] = useState(post?.revision ?? 0);
  const mutation = useSupportMutation(owner);
  const input = {
    id: post?.id ?? null,
    kind,
    title,
    body,
    topic,
    visibility,
    targetDate: kind === "prediction" ? date : null,
    revision,
  };
  const dirty = useUnsavedChanges(JSON.stringify(input));
  const changedElsewhere = !!post && post.revision !== revision;
  if (post?.contentLocked) return <p>게시한 내용은 바꿀 수 없어요. 새 글로 작성해 주세요.</p>;
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        if (changedElsewhere) return;
        void mutation.run(
          "intent-save",
          input,
          (requestId) => api.intentSaveFn({ data: { ...input, requestId } }),
          (result) => {
            dirty.clear();
            announceCommunityChange();
            saved(result.id);
          },
        );
      }}
    >
      <SupportFeedback {...mutation} />
      {changedElsewhere && (
        <div role="status" className="space-y-2">
          <p>다른 변경이 있어요. 입력 내용은 유지했어요.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!post || !dirty.confirmDiscard()) return;
              setTitle(post.title);
              setBody(post.body);
              setTopic(post.topic);
              setVisibility(post.visibility);
              setDate(post.targetDate ?? "");
              setRevision(post.revision);
              dirty.clear(
                JSON.stringify({
                  id: post.id,
                  kind,
                  title: post.title,
                  body: post.body,
                  topic: post.topic,
                  visibility: post.visibility,
                  targetDate: post.targetDate,
                  revision: post.revision,
                }),
              );
            }}
          >
            최신 내용 불러오기
          </Button>
        </div>
      )}
      <label className="block space-y-1">
        <span>제목</span>
        <input
          required
          maxLength={160}
          className={supportInput}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <Topic value={topic} onChange={(v) => setTopic(v as IntentPost["topic"])} />
      {kind === "prediction" ? (
        <label className="block space-y-1">
          <span>대상 날짜</span>
          <input
            type="date"
            required
            className={supportInput}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      ) : (
        <label className="block space-y-1">
          <span>공개 범위</span>
          <select
            className={supportInput}
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as "public" | "private")}
          >
            <option value="private">나만 보기</option>
            <option value="public">모두 보기</option>
          </select>
        </label>
      )}
      <label className="block space-y-1">
        <span>내용</span>
        <textarea
          required
          maxLength={5000}
          rows={8}
          className={supportInput}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <Button
        type="submit"
        variant="gold"
        disabled={mutation.pending || changedElsewhere || !title.trim() || !body.trim()}
      >
        초안 저장
      </Button>
    </form>
  );
}
type Detail = Awaited<ReturnType<typeof api.intentGetFn>>;
function IntentDetailView({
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
  data: Detail;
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
    announceCommunityChange();
    reload();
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
    setReaction(mutation, owner, p.id, targetKind, id, liked, updated);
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
            <SignIn kind={p.kind} />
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
export function IntentModerationPage() {
  const { user, loading } = useAuth();
  const access = useAdminAccess();
  return (
    <Frame title="전망·소원 관리">
      <Link className="underline" to="/admin">
        관리자 홈
      </Link>
      {loading || access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : user && access.isAdmin ? (
        <>
          <Moderation key={user.id} owner={user.id} />
          <PredictionOpinionModeration key={`opinions:${user.id}`} owner={user.id} />
        </>
      ) : (
        <p>관리자만 이용할 수 있어요.</p>
      )}
    </Frame>
  );
}
function Moderation({ owner }: { owner: string }) {
  const [page, setPage] = useState(1);
  const state = useForumLoad(`intent-reports:${owner}:${page}`, true, () =>
    api.intentReportsFn({ data: { page } }),
  );
  return (
    <>
      <SupportLoadState {...state} />
      {state.data?.items.length === 0 && <p>접수된 신고가 없어요.</p>}
      {state.data?.items.map((r) => (
        <ModerationRow
          key={`${r.id}:${r.revision}:${r.targetRevision}`}
          owner={owner}
          report={r}
          reload={state.reload}
        />
      ))}
      {state.data && <SupportPager {...state.data} onPage={setPage} />}
    </>
  );
}
function ModerationRow({
  owner,
  report: r,
  reload,
}: {
  owner: string;
  report: IntentReport;
  reload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const mutation = useSupportMutation(owner);
  const dirty = useUnsavedChanges(reason);
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        setConfirming(true);
      }}
    >
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogTitle>{r.hidden ? "숨김 해제" : "내용 숨기기"}</AlertDialogTitle>
          <AlertDialogDescription>
            {r.hidden
              ? "작성자의 게시 상태와 공개 범위에 따라 다시 표시돼요."
              : "목록과 참여 화면에서 숨겨져요. 게시 이력과 신고는 보관돼요."}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const input = {
                  id: r.id,
                  hidden: !r.hidden,
                  reason,
                  revision: r.revision,
                  targetRevision: r.targetRevision,
                };
                void mutation.run(
                  "intent-moderate",
                  input,
                  (requestId) => api.intentModerateFn({ data: { ...input, requestId } }),
                  () => {
                    dirty.clear();
                    announceCommunityChange();
                    reload();
                  },
                );
              }}
            >
              {r.hidden ? "숨김 해제" : "숨기기"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <h2 className="font-semibold">
        {titleFor(r.kind)} · {r.targetKind === "post" ? "글" : "댓글"} 신고
      </h2>
      <p>
        {reportReasons[r.reason] ?? "기타"} · {r.status === "open" ? "검토 대기" : "검토됨"} ·{" "}
        {r.hidden ? "숨김" : "표시 중"}
      </p>
      <blockquote className="whitespace-pre-wrap break-words">{r.reportedText}</blockquote>
      <p className="whitespace-pre-wrap break-words">{r.detail}</p>
      {r.resolution && <p>이전 처리: {r.resolution}</p>}
      <SupportFeedback {...mutation} />
      <label className="block space-y-1">
        <span>처리 사유</span>
        <textarea
          required
          minLength={5}
          maxLength={500}
          className={supportInput}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <Button disabled={mutation.pending || reason.trim().length < 5}>
        {r.hidden ? "숨김 해제" : "숨기기"}
      </Button>
    </form>
  );
}
