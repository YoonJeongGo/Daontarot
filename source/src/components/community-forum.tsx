import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { forumScrollKey, readForumScroll, rememberForumScroll } from "@/lib/forum-navigation";
import {
  forumEditorReturn,
  forumEditorSeed,
  forumReaderReturn,
} from "@/lib/forum-editor-navigation";
import * as api from "@/lib/forum.functions";
import {
  forumBoards,
  forumTopics,
  forumSpecialties,
  forumSorts,
  forumDefaultSearch,
  forumSearch,
  type ForumSearch,
  type ForumPost,
  type ForumComment,
  type ForumReport,
} from "@/lib/forum";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import {
  AuthConnectionRetry,
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-6 pb-24">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function SignIn({ redirectTo }: { redirectTo: string }) {
  const { error } = useAuth();
  if (error) return <AuthConnectionRetry message={error} />;
  return (
    <p className="py-3">
      <Link className="underline" to="/login" search={{ redirectTo }}>
        로그인
      </Link>{" "}
      후 참여할 수 있어요.
    </p>
  );
}
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "Asia/Seoul",
  }).format(new Date(value));
function notify(reload: () => void) {
  announceCommunityChange();
  reload();
}
function Choices({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="min-w-0 space-y-1 text-sm">
      <span>{label}</span>
      <select
        className={supportInput}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {Object.entries(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
export function ForumListPage({
  search,
  onChange,
}: {
  search: ForumSearch;
  onChange: (search: ForumSearch) => void;
}) {
  const { user, loading, error } = useAuth();
  return (
    <Frame title="커뮤니티">
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        <ForumList
          key={error ? "offline" : (user?.id ?? "guest")}
          ownerId={error ? null : (user?.id ?? null)}
          search={search}
          onChange={onChange}
        />
      )}
    </Frame>
  );
}
function ForumList({
  ownerId,
  search,
  onChange,
}: {
  ownerId: string | null;
  search: ForumSearch;
  onChange: (search: ForumSearch) => void;
}) {
  const [query, setQuery] = useState(search.query);
  useEffect(() => setQuery(search.query), [search.query]);
  const publicList = useServerFn(api.listForumFn);
  const signedList = useServerFn(api.listSignedForumFn);
  const enabled = search.scope === "all" || !!ownerId;
  const state = useForumLoad(`forum:${ownerId}:${JSON.stringify(search)}`, enabled, () =>
    (ownerId ? signedList : publicList)({ data: search }),
  );
  const scrollKey = forumScrollKey(ownerId, search);
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (!state.data || state.loading || restored.current === scrollKey) return;
    restored.current = scrollKey;
    const position = readForumScroll(scrollKey);
    if (position === null) return;
    const frame = requestAnimationFrame(() =>
      window.scrollTo({ top: position, behavior: "instant" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [state.data, state.loading, scrollKey]);
  const change = (patch: Partial<ForumSearch>) => onChange({ ...search, ...patch, page: 1 });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="커뮤니티 활동" className="flex flex-wrap gap-2">
          {(
            [
              ["all", "전체 글"],
              ["mine", "내 글"],
              ["commented", "댓글 단 글"],
            ] as const
          ).map(([scope, label]) => (
            <Button
              key={scope}
              variant={search.scope === scope ? "secondary" : "ghost"}
              aria-pressed={search.scope === scope}
              onClick={() => change({ scope })}
            >
              {label}
            </Button>
          ))}
        </nav>
        <Button asChild>
          <Link to="/community/write" search={{ ...search, postId: undefined }}>
            글쓰기
          </Link>
        </Button>
      </div>
      <nav aria-label="게시판" className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => onChange({ ...forumDefaultSearch, sort: "popular" })}
        >
          인기 글
        </Button>
        {Object.entries({ all: "전체", ...forumBoards }).map(([board, label]) => (
          <Button
            key={board}
            variant={search.board === board ? "secondary" : "outline"}
            aria-pressed={search.board === board}
            onClick={() =>
              change({
                board: board as ForumSearch["board"],
                specialty: board === "review" ? search.specialty : "all",
              })
            }
          >
            {label}
          </Button>
        ))}
        <Link className="inline-flex min-h-11 items-center px-3 underline" to="/questions">
          고민 Q&amp;A
        </Link>
        <Link className="inline-flex min-h-11 items-center px-3 underline" to="/predictions">
          상담사 전망
        </Link>
        <Link className="inline-flex min-h-11 items-center px-3 underline" to="/wishes">
          소원 모음
        </Link>
      </nav>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          change({ query: query.trim() });
        }}
      >
        <input
          aria-label="커뮤니티 검색"
          className={supportInput}
          placeholder="제목·내용 검색"
          value={query}
          maxLength={80}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setQuery("");
              change({ query: "" });
            }}
          >
            지우기
          </Button>
        )}
        <Button type="submit">검색</Button>
      </form>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Choices
          label="주제"
          value={search.topic}
          options={{ all: "전체", ...forumTopics }}
          onChange={(topic) => change({ topic: topic as ForumSearch["topic"] })}
        />
        <Choices
          label="정렬"
          value={search.sort}
          options={forumSorts}
          onChange={(sort) => change({ sort: sort as ForumSearch["sort"] })}
        />
        {(search.board === "review" || search.specialty !== "all") && (
          <Choices
            label="상담 분야"
            value={search.specialty}
            options={forumSpecialties}
            onChange={(specialty) => change({ specialty: specialty as ForumSearch["specialty"] })}
          />
        )}
      </div>
      {(search.sort === "week" || search.sort === "month") && (
        <p className="text-sm text-muted-foreground">
          최근 {search.sort === "week" ? 7 : 30}일 동안 받은 공감이 많은 순서입니다.
        </p>
      )}
      {search.board === "review" && (
        <p className="text-sm text-muted-foreground">
          회원이 남긴 경험담입니다. 상담사 프로필의 이용후기와는 구분됩니다.
        </p>
      )}
      {!enabled && <SignIn redirectTo={forumReaderReturn(search)} />}
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <p className="text-sm text-muted-foreground">{state.data.total}개의 글</p>
          <ul className="divide-y rounded-xl border bg-card">
            {state.data.items.map((post) => (
              <li key={post.id} className="space-y-2 p-4 sm:p-5" data-testid="forum-list-row">
                <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
                  <span>{forumBoards[post.board]}</span>
                  <span>{forumTopics[post.topic]}</span>
                  {post.hidden && <span>숨김</span>}
                  {post.published === false && <span>임시저장</span>}
                </div>
                <Link
                  className="block text-lg font-semibold break-words hover:underline"
                  to={search.scope === "mine" ? "/community/write" : "/community/post/$postId"}
                  params={{ postId: post.id }}
                  search={{ ...search, ...(search.scope === "mine" ? { postId: post.id } : {}) }}
                  onClick={() => rememberForumScroll(scrollKey, window.scrollY)}
                >
                  {post.title}
                </Link>
                <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                  {post.body}
                </p>
                <p className="text-sm text-muted-foreground">
                  {post.alias} · {dateLabel(post.publishedAt ?? post.createdAt)} · 공감{" "}
                  {post.reactionCount} · 댓글 {post.commentCount} · 조회 {post.viewCount ?? 0}
                </p>
              </li>
            ))}
          </ul>
          {state.data.total === 0 && (
            <div className="rounded-xl border border-dashed p-8 text-center">
              <p>
                {search.query
                  ? "검색 결과가 없습니다."
                  : search.scope === "mine"
                    ? "작성한 글이 없습니다."
                    : search.scope === "commented"
                      ? "댓글 단 글이 없습니다."
                      : "첫 이야기를 들려주세요."}
              </p>
              {(search.query || search.topic !== "all" || search.specialty !== "all") && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    change({ query: "", topic: "all", specialty: "all" });
                  }}
                >
                  검색·필터 해제
                </Button>
              )}
            </div>
          )}
          <SupportPager {...state.data} onPage={(page) => onChange({ ...search, page })} />
        </>
      )}
    </>
  );
}
export function ForumDetailPage({
  postId,
  search = forumDefaultSearch,
}: {
  postId: string;
  search?: ForumSearch;
}) {
  const { user, loading, error } = useAuth();
  return (
    <Frame title="커뮤니티">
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
    </Frame>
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
        notify(state.reload);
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
              <span>{dateLabel(state.data.post.publishedAt ?? state.data.post.createdAt)}</span>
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
                    {comment.alias} · {dateLabel(comment.createdAt)}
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
                notify(state.reload);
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
        <SignIn redirectTo={forumReaderReturn(search, postId)} />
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
              () => notify(reload),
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
          <Choices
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
export function ForumEditorPage({
  search,
  postId,
  onSaved,
}: {
  search?: ForumSearch;
  postId?: string;
  onSaved?: (postId: string) => void;
}) {
  const { user, loading, error } = useAuth();
  const access = useAdminAccess();
  const verifiedEditorAdmin = useRef<string | null>(null);
  const editorContainer = useRef<HTMLDivElement>(null);
  const editorFocus = useRef<HTMLElement | null>(null);
  const seed = forumEditorSeed(search);
  const privilegedNewPost = !postId && ["magazine", "notice"].includes(seed.board);
  if (!user || verifiedEditorAdmin.current !== user.id || (!access.loading && !access.isAdmin))
    verifiedEditorAdmin.current = null;
  if (user && !access.loading && access.isAdmin) verifiedEditorAdmin.current = user.id;
  const retainedAdmin = !!user && verifiedEditorAdmin.current === user.id;
  const suspended = privilegedNewPost && access.loading;
  useEffect(() => {
    const target = editorFocus.current;
    if (
      !suspended &&
      retainedAdmin &&
      document.activeElement === document.body &&
      target?.isConnected &&
      editorContainer.current?.contains(target)
    )
      target.focus();
  }, [suspended, retainedAdmin]);
  const returnSearch = search
    ? forumSearch(search)
    : { ...forumDefaultSearch, scope: "mine" as const };
  return (
    <Frame title={postId ? "글 수정" : "글쓰기"}>
      <Link className="underline" to="/community" search={returnSearch}>
        {search ? "목록으로" : "내 글"}
      </Link>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : !user || error ? (
        <SignIn redirectTo={forumEditorReturn(search, postId)} />
      ) : privilegedNewPost && access.loading && !retainedAdmin ? (
        <p role="status">작성 권한을 확인하고 있어요.</p>
      ) : privilegedNewPost && !retainedAdmin ? (
        <p role="alert">이 게시판에 글을 작성할 권한이 없습니다.</p>
      ) : (
        <>
          {suspended && <p role="status">작성 권한을 확인하고 있어요.</p>}
          <div
            ref={editorContainer}
            hidden={suspended}
            inert={suspended}
            onFocusCapture={(event) => {
              if (event.target instanceof HTMLElement) editorFocus.current = event.target;
            }}
          >
            <fieldset disabled={suspended} className="min-w-0">
              <ForumEditor
                key={`${user.id}:${postId ?? "new"}`}
                ownerId={user.id}
                postId={postId}
                isAdmin={access.isAdmin || (privilegedNewPost && retainedAdmin)}
                suspended={suspended}
                initialSelection={seed}
                returnSearch={returnSearch}
                onSaved={onSaved}
              />
            </fieldset>
          </div>
        </>
      )}
    </Frame>
  );
}
type Draft = Pick<ForumPost, "board" | "topic" | "specialty" | "title" | "body">;
const emptyDraft: Draft = {
  board: "general",
  topic: "general",
  specialty: "all",
  title: "",
  body: "",
};
const toDraft = (post: ForumPost): Draft => ({
  board: post.board,
  topic: post.topic,
  specialty: post.specialty,
  title: post.title,
  body: post.body,
});
function ForumEditor({
  ownerId,
  postId,
  isAdmin,
  suspended,
  initialSelection,
  returnSearch,
  onSaved,
}: {
  ownerId: string;
  postId?: string;
  isAdmin: boolean;
  suspended: boolean;
  initialSelection: Pick<Draft, "board" | "topic" | "specialty">;
  returnSearch: ForumSearch;
  onSaved?: (postId: string) => void;
}) {
  const get = useServerFn(api.getOwnForumFn);
  const save = useServerFn(api.saveForumFn);
  const publish = useServerFn(api.publishForumFn);
  const [draft, setDraft] = useState<Draft>(() => ({ ...emptyDraft, ...initialSelection }));
  const { clear: clearUnsaved } = useUnsavedChanges(JSON.stringify(draft));
  const [saved, setSaved] = useState<ForumPost | null>(null);
  const [removed, setRemoved] = useState(false);
  const initialized = useRef(false);
  const mutation = useSupportMutation(ownerId);
  const state = useForumLoad(`forum-editor:${ownerId}:${postId}`, !!postId, () =>
    get({ data: { postId: postId!, page: 1 } }),
  );
  useEffect(() => {
    if (state.data && !initialized.current) {
      initialized.current = true;
      clearUnsaved(JSON.stringify(toDraft(state.data.post)));
      setSaved(state.data.post);
      setDraft(toDraft(state.data.post));
    }
  }, [state.data, clearUnsaved]);
  const dirty = !saved || JSON.stringify(draft) !== JSON.stringify(toDraft(saved));
  const allowed = !postId || (!!state.data && !state.loading && !state.error);
  const changedElsewhere = saved && state.data && saved.revision !== state.data.post.revision;
  const resetLatest = () => {
    if (state.data && (!dirty || window.confirm("작성 중인 내용을 최신 저장본으로 바꿀까요?"))) {
      clearUnsaved(JSON.stringify(toDraft(state.data.post)));
      setSaved(state.data.post);
      setDraft(toDraft(state.data.post));
      mutation.clear();
    }
  };
  const publishAction = (action: "publish" | "unpublish" | "delete") => {
    if (
      suspended ||
      !saved ||
      (action === "delete" &&
        !window.confirm("글을 삭제할까요? 공개 글과 댓글이 목록에서 사라집니다.")) ||
      (action === "publish" && !window.confirm("이 글을 공개할까요?"))
    )
      return;
    const data = { postId: saved.id, revision: saved.revision, action };
    void mutation.run(
      `forum-publication:${saved.id}`,
      data,
      (requestId) => publish({ data: { ...data, requestId } }),
      (result) => {
        if (action === "delete") {
          clearUnsaved();
          setRemoved(true);
        } else
          setSaved(
            (old) =>
              old && {
                ...old,
                revision: result.revision,
                published: action === "publish",
                publishedAt: action === "publish" ? new Date().toISOString() : null,
              },
          );
        notify(state.reload);
      },
    );
  };
  if (removed)
    return (
      <p role="status">
        삭제했습니다.{" "}
        <Link className="underline" to="/community" search={returnSearch}>
          목록으로 돌아가기
        </Link>
      </p>
    );
  return (
    <>
      <SupportLoadState {...state} />
      <SupportFeedback {...mutation} />
      {changedElsewhere && (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <p>다른 변경이 있습니다.</p>
          <Button variant="outline" onClick={resetLatest}>
            최신 내용 불러오기
          </Button>
        </div>
      )}
      {(!postId || initialized.current) && (
        <form
          className={supportPanel}
          onSubmit={(e) => {
            e.preventDefault();
            if (suspended) return;
            const data = { ...draft, postId: saved?.id ?? null, revision: saved?.revision ?? 0 };
            void mutation.run(
              `forum-save:${saved?.id ?? "new"}`,
              data,
              (requestId) => save({ data: { ...data, requestId } }),
              (post) => {
                clearUnsaved(JSON.stringify(toDraft(post)));
                setSaved(post);
                setDraft(toDraft(post));
                initialized.current = true;
                announceCommunityChange();
                if (!postId) onSaved?.(post.id);
                else state.reload();
              },
            );
          }}
        >
          <fieldset disabled={mutation.pending} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Choices
                label="게시판"
                value={draft.board}
                options={
                  isAdmin
                    ? forumBoards
                    : {
                        general: forumBoards.general,
                        anonymous: forumBoards.anonymous,
                        review: forumBoards.review,
                      }
                }
                disabled={!!saved || mutation.pending}
                onChange={(board) =>
                  setDraft((old) => ({ ...old, board: board as Draft["board"] }))
                }
              />
              <Choices
                label="주제"
                value={draft.topic}
                options={forumTopics}
                onChange={(topic) =>
                  setDraft((old) => ({ ...old, topic: topic as Draft["topic"] }))
                }
              />
              {draft.board === "review" && (
                <Choices
                  label="상담 분야"
                  value={draft.specialty}
                  options={forumSpecialties}
                  onChange={(specialty) =>
                    setDraft((old) => ({ ...old, specialty: specialty as Draft["specialty"] }))
                  }
                />
              )}
            </div>
            {draft.board === "anonymous" && (
              <p className="text-sm text-muted-foreground">
                다른 이용자에게 익명으로 표시됩니다. 운영자는 신고 처리에 필요한 작성 정보를 확인할
                수 있습니다.
              </p>
            )}
            {draft.board === "review" && (
              <p className="text-sm text-muted-foreground">
                직접 겪은 이야기를 남겨주세요. 상담사 프로필의 이용후기로 등록되지는 않습니다.
              </p>
            )}
            <label className="block space-y-2">
              <span>제목</span>
              <input
                className={supportInput}
                value={draft.title}
                maxLength={160}
                required
                onChange={(e) => setDraft((old) => ({ ...old, title: e.target.value }))}
              />
            </label>
            <label className="block space-y-2">
              <span>내용</span>
              <textarea
                className={`${supportInput} min-h-64`}
                value={draft.body}
                maxLength={10000}
                required
                onChange={(e) => setDraft((old) => ({ ...old, body: e.target.value }))}
              />
            </label>
            <p className="text-sm text-muted-foreground">
              임시저장은 나만 볼 수 있어요. 다른 사람의 연락처·개인정보는 올리지 마세요.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant="outline"
                disabled={mutation.pending || !allowed || !draft.title.trim() || !draft.body.trim()}
              >
                임시저장
              </Button>
              <Button
                type="button"
                disabled={mutation.pending || !allowed || dirty || !saved || saved.hidden}
                onClick={() => publishAction("publish")}
              >
                {saved?.published ? "수정본 게시" : "게시"}
              </Button>
              {saved?.published && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={mutation.pending || !allowed}
                  onClick={() => publishAction("unpublish")}
                >
                  공개 중단
                </Button>
              )}
            </div>
            {saved && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                <p className="text-sm text-muted-foreground">
                  {saved.hidden
                    ? "운영 검토로 숨겨진 글입니다."
                    : saved.published
                      ? "게시 중"
                      : "임시저장됨"}
                  {dirty ? " · 저장하지 않은 변경" : ""}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={mutation.pending || !allowed}
                  onClick={() => publishAction("delete")}
                >
                  글 삭제
                </Button>
              </div>
            )}
          </fieldset>
        </form>
      )}
    </>
  );
}
export function ForumModerationPage() {
  const access = useAdminAccess();
  return (
    <Frame title="커뮤니티 신고">
      <nav className="flex flex-wrap gap-4">
        <Link className="underline" to="/community">
          커뮤니티
        </Link>
        <Link className="underline" to="/community/write">
          매거진·공지 작성
        </Link>
      </nav>
      {access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : access.isAdmin && access.userId ? (
        <ForumModeration key={access.userId} ownerId={access.userId} />
      ) : (
        <p role="alert">관리자만 볼 수 있습니다.</p>
      )}
    </Frame>
  );
}
function ForumModeration({ ownerId }: { ownerId: string }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<"all" | "open" | "resolved">("all");
  const list = useServerFn(api.listForumReportsFn);
  const state = useForumLoad(`forum-reports:${ownerId}:${page}:${status}`, true, () =>
    list({ data: { page, status } }),
  );
  return (
    <>
      <Choices
        label="처리 상태"
        value={status}
        options={{ all: "전체", open: "검토 전", resolved: "처리됨" }}
        onChange={(value) => {
          setStatus(value as typeof status);
          setPage(1);
        }}
      />
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <ul className="space-y-4">
            {state.data.items.map((row) => (
              <ModerationRow key={row.id} ownerId={ownerId} row={row} reload={state.reload} />
            ))}
          </ul>
          {state.data.total === 0 && <p>접수된 신고가 없습니다.</p>}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </>
  );
}
function ModerationRow({
  ownerId,
  row,
  reload,
}: {
  ownerId: string;
  row: ForumReport;
  reload: () => void;
}) {
  const [note, setNote] = useState("");
  const mutation = useSupportMutation(ownerId);
  const moderate = useServerFn(api.moderateForumFn);
  const reasons: Record<string, string> = {
    privacy: "개인정보",
    abuse: "욕설·괴롭힘",
    spam: "광고·도배",
    other: "기타",
  };
  return (
    <li className={supportPanel} data-testid="forum-report">
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="font-semibold">
          {row.targetKind === "post" ? "게시글" : "댓글"} · {reasons[row.reason]}
        </h2>
        <p>
          {row.deleted ? "삭제됨" : row.hidden ? "숨김" : "공개"} ·{" "}
          {row.status === "open" ? "검토 전" : "처리됨"}
        </p>
      </div>
      <p className="whitespace-pre-wrap break-words">{row.detail}</p>
      <details>
        <summary className="cursor-pointer py-2">신고 당시 내용</summary>
        <p className="whitespace-pre-wrap break-words">{row.reportedText}</p>
      </details>
      <details>
        <summary className="cursor-pointer py-2">현재 내용</summary>
        <p className="whitespace-pre-wrap break-words">{row.targetText}</p>
      </details>
      <label className="block space-y-1">
        <span>처리 사유</span>
        <textarea
          className={supportInput}
          value={note}
          minLength={5}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {[true, false].map((hidden) => (
          <Button
            key={String(hidden)}
            variant={hidden ? "outline" : "secondary"}
            disabled={row.deleted || mutation.pending || note.trim().length < 5}
            onClick={() => {
              if (
                !window.confirm(
                  hidden ? "이 내용을 숨길까요?" : "이 내용을 공개 상태로 처리할까요?",
                )
              )
                return;
              const data = {
                reportId: row.id,
                hidden,
                note,
                revision: row.revision,
                targetRevision: row.targetRevision,
              };
              void mutation.run(
                `forum-moderate:${row.id}`,
                data,
                (requestId) => moderate({ data: { ...data, requestId } }),
                () => {
                  setNote("");
                  notify(reload);
                },
              );
            }}
          >
            {hidden ? "숨김 처리" : row.hidden ? "복원" : "공개 유지"}
          </Button>
        ))}
      </div>
      <SupportFeedback {...mutation} />
      {row.history.length > 0 && (
        <details>
          <summary className="cursor-pointer py-2">처리 이력</summary>
          <ul className="space-y-2">
            {row.history.map((h, i) => (
              <li key={i} className="text-sm">
                {h.action === "moderation_hide" ? "숨김" : "공개"} · {dateLabel(h.createdAt)}
                <p className="whitespace-pre-wrap break-words">{h.reason}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}
