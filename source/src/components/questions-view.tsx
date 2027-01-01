import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useQuestionsLoad } from "@/lib/use-questions-load";
import * as api from "@/lib/questions.functions";
import { questionPercent, questionStatusLabel, type QuestionFilters } from "@/lib/questions";
import { Button } from "./ui/button";
import { QuestionParticipationLeaders, QuestionPopularPreview } from "./question-connections";
import { questionDetailHref, questionListHref } from "@/lib/question-list-navigation";
import {
  AuthConnectionRetry,
  SupportLoadState,
  SupportPager,
  SupportSignIn,
  supportInput,
  supportPanel,
} from "./support-ui";
import { QuestionFrame } from "./question-frame";
import { questionDate } from "@/lib/community-dates";

export function QuestionsListPage({
  filters,
  onFilter,
}: {
  filters: QuestionFilters;
  onFilter: (v: QuestionFilters) => void;
}) {
  const { user, loading, error } = useAuth();
  const ownerId = error ? null : (user?.id ?? null);
  return (
    <QuestionFrame title="고민 상담">
      <QuestionPopularPreview />
      <QuestionParticipationLeaders />
      {error && <AuthConnectionRetry message={error} />}
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        (!error || filters.scope === "all") && (
          <QuestionList
            key={ownerId ?? "guest"}
            ownerId={ownerId}
            filters={filters}
            onFilter={onFilter}
          />
        )
      )}
    </QuestionFrame>
  );
}
function QuestionList({
  ownerId,
  filters,
  onFilter,
}: {
  ownerId: string | null;
  filters: QuestionFilters;
  onFilter: (v: QuestionFilters) => void;
}) {
  const [query, setQuery] = useState(filters.query);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => setQuery(filters.query), [filters.query]);
  const pub = useServerFn(api.listQuestionsFn);
  const signed = useServerFn(api.listSignedQuestionsFn);
  const allowed = filters.scope === "all" || !!ownerId;
  const state = useQuestionsLoad(`questions:${ownerId}:${JSON.stringify(filters)}`, allowed, () =>
    (ownerId ? signed : pub)({ data: filters }),
  );
  const filter = (v: Partial<QuestionFilters>) => onFilter({ ...filters, ...v, page: 1 });
  return (
    <>
      {!allowed ? (
        <SupportSignIn redirectTo={questionListHref(filters)} />
      ) : (
        <>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              filter({ query });
            }}
          >
            <input
              aria-label="질문 검색"
              ref={searchInput}
              placeholder="궁금한 내용을 찾아보세요"
              className={`${supportInput} min-w-0 flex-1 basis-44`}
              value={query}
              maxLength={80}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button>검색</Button>
            {(query || filters.query) && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setQuery("");
                  filter({ query: "" });
                  searchInput.current?.focus();
                }}
              >
                지우기
              </Button>
            )}
          </form>
          <div className="flex flex-wrap gap-3">
            <label className="flex-1 min-w-32">
              질문 유형
              <select
                className={supportInput}
                value={filters.kind}
                onChange={(e) => filter({ kind: e.target.value as QuestionFilters["kind"] })}
              >
                <option value="all">전체</option>
                <option value="choice">객관식</option>
                <option value="text">주관식</option>
              </select>
            </label>
            <label className="flex-1 min-w-32">
              정렬
              <select
                className={supportInput}
                value={filters.sort}
                onChange={(e) => filter({ sort: e.target.value as QuestionFilters["sort"] })}
              >
                <option value="recent">최신순</option>
                <option value="popular">공감순</option>
                <option value="participation">상담사 참여순</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={filters.access === "public"}
                onChange={(e) => filter({ access: e.target.checked ? "public" : "all" })}
              />
              공개글만
            </label>
          </div>
          <SupportLoadState {...state} />
          {state.data && (
            <>
              <ul className="divide-y rounded-xl border bg-card">
                {state.data.items.map((q) => (
                  <li key={q.id} className="p-4 space-y-2" data-testid="qna-question-row">
                    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                      <span>{q.kind === "choice" ? "객관식" : "주관식"}</span>
                      <span>{q.visibility === "private" ? "지정 상담사에게만" : "공개"}</span>
                      <span>{questionStatusLabel(q)}</span>
                      <span>일반 댓글 {q.commentCount ?? 0}</span>
                    </div>
                    <a
                      className="block text-lg font-semibold break-words"
                      href={questionDetailHref(q.id, filters)}
                    >
                      {q.title}
                    </a>
                    <p className="line-clamp-2 break-words text-sm">{q.body}</p>
                    {q.kind === "choice" && q.choices && (
                      <div className="space-y-1 text-sm" aria-label="선택지 응답 현황">
                        <p>상담사 응답 {q.answerCount}명</p>
                        {q.choices.map((choice) => (
                          <p key={choice.index}>
                            {choice.label} · {choice.count}명 (
                            {questionPercent(choice.count, q.answerCount)}%)
                          </p>
                        ))}
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {q.authorLabel} · {questionDate(q.createdAt)} · 공감 {q.reactionCount}
                    </p>
                  </li>
                ))}
              </ul>
              {state.data.total === 0 && (
                <div className={supportPanel}>
                  <p>
                    {filters.query
                      ? "검색 결과가 없어요."
                      : filters.scope === "mine"
                        ? "아직 작성한 질문이 없어요."
                        : filters.scope === "inbox"
                          ? "받은 질문이 없어요."
                          : "아직 올라온 질문이 없어요."}
                  </p>
                  <a className="underline" href="/questions/write">
                    질문하기
                  </a>
                </div>
              )}
              <SupportPager {...state.data} onPage={(page) => onFilter({ ...filters, page })} />
            </>
          )}
        </>
      )}
    </>
  );
}
