import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useForumLoad } from "@/lib/use-forum-load";
import { forumScrollKey, readForumScroll, rememberForumScroll } from "@/lib/forum-navigation";
import { forumReaderReturn } from "@/lib/forum-editor-navigation";
import * as api from "@/lib/forum.functions";
import {
  forumBoards,
  forumTopics,
  forumSpecialties,
  forumSorts,
  forumDefaultSearch,
  type ForumSearch,
} from "@/lib/forum";
import { Button } from "./ui/button";
import { SupportLoadState, SupportPager, supportInput } from "./support-ui";
import { ForumFrame, ForumSignIn, ForumChoices } from "./forum-ui";
import { forumDate } from "@/lib/community-dates";

export function ForumListPage({
  search,
  onChange,
}: {
  search: ForumSearch;
  onChange: (search: ForumSearch) => void;
}) {
  const { user, loading, error } = useAuth();
  return (
    <ForumFrame title="커뮤니티">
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
    </ForumFrame>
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
        <ForumChoices
          label="주제"
          value={search.topic}
          options={{ all: "전체", ...forumTopics }}
          onChange={(topic) => change({ topic: topic as ForumSearch["topic"] })}
        />
        <ForumChoices
          label="정렬"
          value={search.sort}
          options={forumSorts}
          onChange={(sort) => change({ sort: sort as ForumSearch["sort"] })}
        />
        {(search.board === "review" || search.specialty !== "all") && (
          <ForumChoices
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
      {!enabled && <ForumSignIn redirectTo={forumReaderReturn(search)} />}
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
                  {post.alias} · {forumDate(post.publishedAt ?? post.createdAt)} · 공감{" "}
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
