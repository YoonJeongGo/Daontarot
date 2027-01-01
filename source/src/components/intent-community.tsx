import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { announceCommunityChange } from "@/lib/use-community-load";
import * as api from "@/lib/intents.functions";
import {
  intentFilterChange,
  intentTitle,
  type IntentDetail,
  intentListRequest,
  intentListReturn,
  intentPostSearch,
  intentSavedPostSearch,
  intentTopics,
  type IntentKind,
  type IntentSearch,
} from "@/lib/intents";
import { Button } from "./ui/button";
import { IntentTime } from "./intent-time";
import { IntentShare } from "./intent-share";
import { IntentAuthor } from "./intent-author";
import {
  classifyIntentCommentFailure,
  safeIntentCommentError,
} from "@/lib/intent-comment-feedback";
import {
  SupportFeedback,
  AuthConnectionRetry,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { setIntentReaction } from "@/lib/intent-reaction";
import { IntentFrame, IntentSignIn, IntentTopic } from "./intent-ui";
import { IntentDetailView } from "./intent-detail";
import { IntentEditor } from "./intent-editor";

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
    <IntentFrame title={intentTitle(kind)}>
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
    </IntentFrame>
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
    data: IntentDetail & { localReadId: number };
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
          <IntentSignIn kind={kind} />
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
      {!owner && <IntentSignIn kind={kind} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <IntentTopic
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
          aria-label={`${intentTitle(kind)} 검색`}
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
                      setIntentReaction(
                        reaction,
                        owner,
                        { postId: p.id, targetKind: "post", targetId: p.id, liked: !p.liked },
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
