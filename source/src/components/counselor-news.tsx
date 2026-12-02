import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { announceCommunityChange } from "@/lib/use-community-load";
import { useNewsLoad } from "@/lib/use-news-load";
import { useSupportMutation } from "@/lib/support-client";
import { getMyCommunityContextFn } from "@/lib/community.functions";
import * as api from "@/lib/news.functions";
import type { NewsPost, NewsComment, NewsReport } from "@/lib/news";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { NewsMediaEditor, NewsMediaGallery } from "./news-media";
import {
  SupportLoadState,
  SupportFeedback,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 py-8 pb-36 space-y-6">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav className="flex flex-wrap gap-4 underline" aria-label="상담사 소식 메뉴">
          <Link to="/news">소식</Link>
          <Link to="/counselor-news">소식 관리</Link>
          <Link to="/support">고객센터</Link>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function Login() {
  return (
    <p>
      참여하려면{" "}
      <Link className="underline" to="/login" search={{ redirectTo: "/news" }}>
        로그인
      </Link>
      해 주세요.
    </p>
  );
}
function changed(reload: () => void) {
  announceCommunityChange();
  reload();
}
export function NewsListPage() {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [page, setPage] = useState(1);
  const list = useServerFn(api.listNewsFn);
  const state = useNewsLoad(`news:${submitted}:${page}`, true, () =>
    list({ data: { query: submitted, page, counselorId: null } }),
  );
  return (
    <Frame title="상담사 소식">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(query);
          setPage(1);
        }}
      >
        <input
          className={supportInput}
          aria-label="소식 제목 검색"
          value={query}
          maxLength={80}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button>검색</Button>
      </form>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <ul className="space-y-4">
            {state.data.items.map((post) => (
              <li key={post.id} className={supportPanel} data-testid="news-public-row">
                <Link
                  className="font-semibold underline"
                  to="/news/$postId"
                  params={{ postId: post.id }}
                >
                  {post.title}
                </Link>
                <p>
                  {post.counselorName} · 댓글 {post.commentCount} · 공감 {post.reactionCount}
                </p>
              </li>
            ))}
          </ul>
          {state.data.total === 0 && <p>게시된 소식이 없습니다.</p>}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </Frame>
  );
}
export function NewsDetailPage({ postId }: { postId: string }) {
  const { user, loading } = useAuth();
  return (
    <Frame title="소식 상세">
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        <Detail
          key={`${postId}:${user?.id ?? "guest"}`}
          postId={postId}
          ownerId={user?.id ?? null}
        />
      )}
    </Frame>
  );
}
function Detail({ postId, ownerId }: { postId: string; ownerId: string | null }) {
  const [page, setPage] = useState(1);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const changeDraft = (key: string, value: string | null) =>
    setDrafts((old) => {
      const next = { ...old };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
  const publicGet = useServerFn(api.getNewsFn);
  const signedGet = useServerFn(api.getSignedNewsFn);
  const state = useNewsLoad(`news-detail:${postId}:${ownerId}:${page}`, true, () =>
    (ownerId ? signedGet : publicGet)({ data: { postId, page } }),
  );
  return (
    <>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          <article className={supportPanel} data-testid="news-post">
            <h2 className="text-xl font-semibold break-words">{state.data.post.title}</h2>
            <Link
              className="underline"
              to="/counselors/$tarotistId"
              params={{ tarotistId: state.data.post.counselorId }}
            >
              {state.data.post.counselorName}
            </Link>
            <p className="whitespace-pre-wrap break-words" data-testid="news-post-body">
              {state.data.post.body}
            </p>
            <NewsMediaGallery postId={postId} />
            {ownerId ? (
              <ReactionAndReport
                ownerId={ownerId}
                postId={postId}
                kind="post"
                targetId={postId}
                liked={state.data.post.liked}
                count={state.data.post.reactionCount}
                reload={state.reload}
              />
            ) : (
              <Login />
            )}
          </article>
          <section aria-label="소식 댓글" className="space-y-4">
            <h2 className="text-xl">댓글 {state.data.post.commentCount}개</h2>
            {ownerId && (
              <CommentEditor
                key={`new:${ownerId}:${postId}`}
                postId={postId}
                ownerId={ownerId}
                reload={state.reload}
                draft={drafts.new}
                onDraftChange={(value) => changeDraft("new", value)}
              />
            )}
            {state.data.comments.map((comment) => (
              <Comment
                key={`${comment.id}:${comment.revision}`}
                postId={postId}
                ownerId={ownerId}
                comment={comment}
                reload={state.reload}
                draft={drafts[comment.id]}
                onDraftChange={(value) => changeDraft(comment.id, value)}
                replyDraft={drafts[`reply:${comment.id}`]}
                onReplyDraftChange={(value) => changeDraft(`reply:${comment.id}`, value)}
              />
            ))}
            <SupportPager
              page={page}
              total={state.data.post.commentCount}
              size={20}
              onPage={setPage}
            />
          </section>
        </>
      )}
    </>
  );
}
function Comment({
  postId,
  ownerId,
  comment,
  reload,
  draft,
  onDraftChange,
  replyDraft,
  onReplyDraftChange,
}: {
  postId: string;
  ownerId: string | null;
  comment: NewsComment;
  reload: () => void;
  draft: string | undefined;
  onDraftChange: (value: string | null) => void;
  replyDraft: string | undefined;
  onReplyDraftChange: (value: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [replying, setReplying] = useState(false);
  return (
    <article className={supportPanel} data-testid="news-comment">
      {comment.parentId && (
        <p className="text-xs text-muted-foreground">{comment.parentAlias}님의 댓글에 답글</p>
      )}
      <p className="text-sm">{comment.alias}</p>
      <p className="whitespace-pre-wrap break-words" data-testid="news-comment-body">
        {comment.body}
      </p>
      {ownerId && (
        <>
          <ReactionAndReport
            ownerId={ownerId}
            postId={postId}
            kind="comment"
            targetId={comment.id}
            liked={comment.liked}
            count={comment.reactionCount}
            reload={reload}
          />
          {comment.canEdit && (
            <>
              <Button variant="outline" onClick={() => setEditing((v) => !v)}>
                내 댓글 수정·삭제
              </Button>
              {editing && (
                <CommentEditor
                  postId={postId}
                  ownerId={ownerId}
                  comment={comment}
                  parentId={comment.parentId ?? undefined}
                  reload={reload}
                  draft={draft}
                  onDraftChange={onDraftChange}
                />
              )}
            </>
          )}
          {!comment.parentId && (
            <>
              <Button
                variant="outline"
                onClick={() => setReplying((value) => !value)}
                aria-expanded={replying || replyDraft !== undefined}
              >
                답글
              </Button>
              {(replying || replyDraft !== undefined) && (
                <CommentEditor
                  postId={postId}
                  ownerId={ownerId}
                  parentId={comment.id}
                  reload={reload}
                  draft={replyDraft}
                  onDraftChange={onReplyDraftChange}
                />
              )}
            </>
          )}
        </>
      )}
    </article>
  );
}
function CommentEditor({
  postId,
  ownerId,
  comment,
  parentId,
  reload,
  draft,
  onDraftChange,
}: {
  postId: string;
  ownerId: string;
  comment?: NewsComment;
  parentId?: string;
  reload: () => void;
  draft: string | undefined;
  onDraftChange: (value: string | null) => void;
}) {
  const body = draft ?? comment?.body ?? "";
  const save = useServerFn(api.saveNewsCommentFn);
  const saveReply = useServerFn(api.saveNewsReplyFn);
  const mutation = useSupportMutation(ownerId);
  const submit = (remove: boolean) => {
    if (
      remove &&
      !window.confirm(
        parentId
          ? "이 답글을 삭제할까요?"
          : "이 댓글과 연결된 답글이 보이지 않게 됩니다. 삭제할까요?",
      )
    )
      return;
    const payload = {
      postId,
      commentId: comment?.id ?? null,
      body: remove ? "" : body,
      revision: comment?.revision ?? 0,
      delete: remove,
    };
    void mutation.run(
      parentId ? "news-reply" : "news-comment",
      parentId ? { ...payload, parentId } : payload,
      (requestId) =>
        parentId
          ? saveReply({ data: { ...payload, parentId, requestId } })
          : save({ data: { ...payload, requestId } }),
      () => {
        onDraftChange(null);
        changed(reload);
      },
    );
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit(false);
      }}
    >
      <label className="block">
        {parentId ? (comment ? "답글 수정" : "답글 작성") : comment ? "댓글 수정" : "댓글 작성"}
        <textarea
          data-testid={parentId ? "news-reply-input" : "news-comment-input"}
          className={supportInput}
          value={body}
          maxLength={2000}
          disabled={mutation.pending}
          onChange={(e) => onDraftChange(e.target.value)}
        />
      </label>
      <div className="flex gap-3">
        <Button
          data-testid={parentId ? "news-reply-save" : "news-comment-save"}
          disabled={mutation.pending || !body.trim()}
        >
          {parentId ? "답글 저장" : "댓글 저장"}
        </Button>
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
function ReactionAndReport({
  ownerId,
  postId,
  kind,
  targetId,
  liked,
  count,
  reload,
}: {
  ownerId: string;
  postId: string;
  kind: "post" | "comment";
  targetId: string;
  liked: boolean;
  count: number;
  reload: () => void;
}) {
  const react = useServerFn(api.reactToNewsFn);
  const report = useServerFn(api.reportNewsFn);
  const mutation = useSupportMutation(ownerId);
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState<"privacy" | "abuse" | "spam" | "other">("privacy");
  const [detail, setDetail] = useState("");
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <Button
          variant="outline"
          aria-pressed={liked}
          disabled={mutation.pending}
          onClick={() => {
            const payload = { postId, targetKind: kind, targetId, liked: !liked };
            void mutation.run(
              "news-reaction",
              payload,
              () => react({ data: payload }),
              () => changed(reload),
            );
          }}
        >
          {liked ? "공감 취소" : "공감"} {count}
        </Button>
        <Button variant="ghost" onClick={() => setReporting((v) => !v)}>
          신고
        </Button>
      </div>
      {reporting && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const payload = { postId, targetKind: kind, targetId, reason, detail };
            void mutation.run(
              "news-report",
              payload,
              (requestId) => report({ data: { ...payload, requestId } }),
              () => {
                setReporting(false);
              },
            );
          }}
        >
          <p className="text-sm">
            신고만으로 글이 숨겨지지는 않습니다. 개인정보·괴롭힘·광고 등 구체적인 문제를 알려주세요.
          </p>
          <label>
            신고 사유
            <select
              className={supportInput}
              value={reason}
              onChange={(e) => setReason(e.target.value as typeof reason)}
            >
              <option value="privacy">개인정보</option>
              <option value="abuse">괴롭힘</option>
              <option value="spam">광고·도배</option>
              <option value="other">기타</option>
            </select>
          </label>
          <label>
            신고 설명
            <textarea
              className={supportInput}
              value={detail}
              maxLength={500}
              onChange={(e) => setDetail(e.target.value)}
            />
          </label>
          <Button disabled={mutation.pending || detail.trim().length < 5}>신고 접수</Button>
        </form>
      )}
      <SupportFeedback {...mutation} />
    </div>
  );
}
export function CounselorNewsPage() {
  const { user, loading } = useAuth();
  return (
    <Frame title="내 소식 관리">
      {loading ? (
        <p>계정 확인 중</p>
      ) : user ? (
        <Management key={user.id} ownerId={user.id} />
      ) : (
        <Login />
      )}
    </Frame>
  );
}
function Management({ ownerId }: { ownerId: string }) {
  const getContext = useServerFn(getMyCommunityContextFn);
  const list = useServerFn(api.listOwnNewsFn);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<NewsPost | null>(null);
  const context = useNewsLoad(
    `news-counselor:${ownerId}`,
    true,
    () => getContext().then((counselor) => ({ counselor })),
    false,
  );
  const counselorId = context.data?.counselor?.tarotistId;
  const state = useNewsLoad(`own-news:${ownerId}:${counselorId}:${page}`, !!counselorId, () =>
    list({ data: { query: "", page, counselorId: counselorId! } }),
  );
  return (
    <>
      <SupportLoadState {...context} />
      {context.data && !counselorId && (
        <p role="alert">연결된 상담사 계정만 소식을 작성할 수 있습니다.</p>
      )}
      {counselorId && (
        <>
          <p className="text-sm text-muted-foreground">
            저장한 소식은 게시 버튼을 눌러야 공개돼요.
          </p>
          <Button
            variant="outline"
            onClick={() => {
              if (!selected || window.confirm("편집 중인 내용을 닫고 새 초안을 작성할까요?"))
                setSelected(null);
            }}
          >
            새 소식 작성
          </Button>
          <NewsEditor
            key={`${selected?.id ?? "new"}:${selected?.revision ?? 0}:${selected?.publicationRevision ?? 0}`}
            ownerId={ownerId}
            counselorId={counselorId}
            post={selected}
            saved={(post) => {
              setSelected(post);
              changed(state.reload);
            }}
            removed={() => {
              setSelected(null);
              changed(state.reload);
            }}
          />
          <SupportLoadState {...state} />
          {state.data && (
            <>
              <ul className="space-y-3">
                {state.data.items.map((post) => (
                  <li key={post.id} className={supportPanel} data-testid="news-own-row">
                    <p>
                      {post.title} ·{" "}
                      {post.hidden ? "관리자 숨김" : post.published ? "게시 중" : "미게시"}
                    </p>
                    <Button
                      variant="outline"
                      onClick={() => {
                        if (
                          !selected ||
                          window.confirm("현재 저장하지 않은 입력을 버리고 선택한 소식을 열까요?")
                        )
                          setSelected(post);
                      }}
                    >
                      편집
                    </Button>
                  </li>
                ))}
              </ul>
              <SupportPager {...state.data} onPage={setPage} />
            </>
          )}
        </>
      )}
    </>
  );
}
function NewsEditor({
  ownerId,
  counselorId,
  post,
  saved,
  removed,
}: {
  ownerId: string;
  counselorId: string;
  post: NewsPost | null;
  saved: (post: NewsPost) => void;
  removed: () => void;
}) {
  const [title, setTitle] = useState(post?.title ?? "");
  const [body, setBody] = useState(post?.body ?? "");
  const save = useServerFn(api.saveNewsFn);
  const publish = useServerFn(api.publishNewsFn);
  const get = useServerFn(api.getOwnNewsFn);
  const mutation = useSupportMutation(ownerId);
  const dirty = title !== (post?.title ?? "") || body !== (post?.body ?? "");
  const publication = (action: "publish" | "unpublish" | "delete") => {
    if (
      !post ||
      (action === "delete" &&
        !window.confirm(
          "소식을 목록에서 삭제할까요? 댓글·반응도 공개 화면에서 접근할 수 없게 됩니다.",
        ))
    )
      return;
    const payload = {
      postId: post.id,
      action,
      revision: post.revision!,
      publicationRevision: post.publicationRevision!,
    };
    void mutation.run(
      "news-publication",
      payload,
      async (requestId) => {
        await publish({ data: { ...payload, requestId } });
        return action === "delete"
          ? null
          : (await get({ data: { postId: post.id, page: 1 } })).post;
      },
      (value) => (value ? saved(value) : removed()),
    );
  };
  return (
    <section className={supportPanel}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const payload = {
            postId: post?.id ?? null,
            counselorId,
            title,
            body,
            revision: post?.revision ?? 0,
          };
          void mutation.run(
            "news-save",
            payload,
            async (requestId) => {
              const result = await save({ data: { ...payload, requestId } });
              return (await get({ data: { postId: result.id, page: 1 } })).post;
            },
            saved,
          );
        }}
      >
        <label className="block">
          소식 제목
          <input
            data-testid="news-title"
            className={supportInput}
            maxLength={160}
            value={title}
            disabled={mutation.pending}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="block">
          소식 본문
          <textarea
            data-testid="news-body"
            className={supportInput}
            rows={8}
            maxLength={10000}
            value={body}
            disabled={mutation.pending}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <Button
          data-testid="news-save"
          disabled={mutation.pending || !title.trim() || !body.trim()}
        >
          초안 저장
        </Button>
      </form>
      {post && (
        <div className="space-y-3">
          <NewsMediaEditor
            ownerId={ownerId}
            postId={post.id}
            revision={post.revision!}
            disabled={mutation.pending || dirty}
            changed={async () => saved((await get({ data: { postId: post.id, page: 1 } })).post)}
          />
          <p data-testid="news-publication">
            {post.hidden ? "관리자 검토로 숨김" : post.published ? "게시 중" : "미게시 초안"}
          </p>
          {post.published && (
            <p className="text-sm text-muted-foreground">수정한 내용은 다시 게시해야 공개돼요.</p>
          )}
          {dirty && <p>먼저 변경 내용을 저장한 후 게시 상태를 변경해 주세요.</p>}
          <div className="flex flex-wrap gap-3">
            <Button
              data-testid="news-publish"
              disabled={mutation.pending || dirty || post.hidden}
              onClick={() => publication("publish")}
            >
              게시
            </Button>
            <Button
              data-testid="news-unpublish"
              variant="outline"
              disabled={mutation.pending || dirty || !post.published}
              onClick={() => publication("unpublish")}
            >
              게시 중단
            </Button>
            <Button
              variant="ghost"
              disabled={mutation.pending || dirty}
              onClick={() => publication("delete")}
            >
              소식 삭제
            </Button>
            <Button
              variant="outline"
              disabled={mutation.pending}
              onClick={() => {
                if (window.confirm("저장하지 않은 입력을 버리고 최신 초안을 불러올까요?"))
                  void mutation.run(
                    "news-reload",
                    { postId: post.id },
                    async () => (await get({ data: { postId: post.id, page: 1 } })).post,
                    saved,
                  );
              }}
            >
              최신 내용 불러오기
            </Button>
          </div>
        </div>
      )}
      <SupportFeedback {...mutation} />
    </section>
  );
}
export function NewsModerationPage() {
  const access = useAdminAccess();
  return (
    <Frame title="소식 신고 관리">
      {access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : access.isAdmin && access.userId ? (
        <Moderation key={access.userId} ownerId={access.userId} />
      ) : (
        <p role="alert">관리자만 소식 신고를 검토할 수 있습니다.</p>
      )}
    </Frame>
  );
}
function Moderation({ ownerId }: { ownerId: string }) {
  const [page, setPage] = useState(1);
  const list = useServerFn(api.listNewsReportsFn);
  const state = useNewsLoad(`news-reports:${ownerId}:${page}`, true, () =>
    list({ data: { query: "", page, counselorId: null } }),
  );
  return (
    <>
      <p>
        신고 내용과 대상을 확인하고 사유를 남깁니다. 단순 비판이나 고객과의 의견 차이를 이유로
        숨기지 마세요.
      </p>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          {state.data.items.map((report) => (
            <ReportEditor
              key={`${report.id}:${report.revision}:${report.targetRevision}`}
              ownerId={ownerId}
              report={report}
              reload={state.reload}
            />
          ))}
          {state.data.total === 0 && <p>접수된 신고가 없습니다.</p>}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </>
  );
}
const newsReportReasonLabels: Record<string, string> = {
  privacy: "개인정보",
  abuse: "욕설·비방",
  spam: "스팸",
  other: "기타",
};
// The database currently supports only open and resolved reports.
const newsReportStatusLabels: Record<string, string> = { open: "접수", resolved: "처리됨" };

function ReportEditor({
  ownerId,
  report,
  reload,
}: {
  ownerId: string;
  report: NewsReport;
  reload: () => void;
}) {
  const [note, setNote] = useState("");
  const moderate = useServerFn(api.moderateNewsFn);
  const mutation = useSupportMutation(ownerId);
  const apply = (hidden: boolean) => {
    const payload = {
      reportId: report.id,
      hidden,
      note,
      revision: report.revision,
      targetRevision: report.targetRevision,
    };
    void mutation.run(
      "news-moderation",
      payload,
      (requestId) => moderate({ data: { ...payload, requestId } }),
      () => changed(reload),
    );
  };
  return (
    <section className={supportPanel} data-testid="news-report-row">
      <p>
        {newsReportReasonLabels[report.reason] ?? "기타"} ·{" "}
        {newsReportStatusLabels[report.status] ?? "상태 확인 필요"} ·{" "}
        {report.hidden ? "숨김" : "공개"}
      </p>
      <p className="font-semibold">현재 게시 내용</p>
      <blockquote
        className="break-words whitespace-pre-wrap"
        data-testid="news-report-current-text"
      >
        {report.targetText}
      </blockquote>
      <details>
        <summary>신고 접수 당시 내용</summary>
        <blockquote
          className="break-words whitespace-pre-wrap"
          data-testid="news-report-original-text"
        >
          {report.reportedText}
        </blockquote>
      </details>
      <p className="break-words whitespace-pre-wrap">{report.detail}</p>
      {report.resolution && <p>이전 처리 사유: {report.resolution}</p>}
      <label>
        처리 사유
        <textarea
          className={supportInput}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={mutation.pending || note.trim().length < 5 || report.deleted}
          onClick={() => apply(true)}
        >
          숨김 처리
        </Button>
        <Button
          variant="outline"
          disabled={mutation.pending || note.trim().length < 5 || report.deleted}
          onClick={() => apply(false)}
        >
          공개 유지·복원
        </Button>
      </div>
      {report.deleted && <p>작성자가 삭제한 글은 복원하지 않습니다.</p>}
      <SupportFeedback {...mutation} />
    </section>
  );
}
