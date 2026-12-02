import { useEffect, useRef, useState, type ReactNode } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useQuestionsLoad } from "@/lib/use-questions-load";
import { announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/questions.functions";
import {
  questionPercent,
  type Question,
  type QuestionDetail,
  type QuestionFilters,
  type QuestionReport,
} from "@/lib/questions";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import {
  QuestionCounselorPreview,
  QuestionParticipationLeaders,
  QuestionPopularPreview,
} from "./question-connections";
import { QuestionComments } from "./question-comments";
import { questionDetailHref, questionListHref } from "@/lib/question-list-navigation";
import {
  AuthConnectionRetry,
  SupportLoadState,
  SupportFeedback,
  SupportPager,
  SupportSignIn,
  supportInput,
  supportPanel,
} from "./support-ui";

function Frame({
  title,
  children,
  showCreate = true,
  listReturnTo,
}: {
  title: string;
  children: ReactNode;
  showCreate?: boolean;
  listReturnTo?: string;
}) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl px-4 py-6 pb-24 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">{title}</h1>
          {showCreate && (
            <a
              className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
              href="/questions/write"
            >
              질문하기
            </a>
          )}
        </div>
        <nav aria-label="고민 상담 메뉴" className="flex flex-wrap gap-4 text-sm underline">
          {listReturnTo && (
            <a href={listReturnTo} data-testid="question-list-return">
              목록으로
            </a>
          )}
          <a href="/questions">모든 질문</a>
          <a href="/questions?scope=mine">내 질문</a>
          <a href="/questions?scope=inbox">받은 질문</a>
          <a href="/community">커뮤니티</a>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
const date = (s: string) => new Date(s).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });
const status = (q: Question) =>
  q.hidden
    ? "숨김"
    : q.status === "draft"
      ? "임시저장"
      : q.status === "closed"
        ? "마감"
        : q.answerCount
          ? `답변 ${q.answerCount}`
          : "답변 기다리는 중";
function changed(reload: () => void) {
  announceCommunityChange();
  reload();
}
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
    <Frame title="고민 상담">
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
    </Frame>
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
                      <span>{status(q)}</span>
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
                      {q.authorLabel} · {date(q.createdAt)} · 공감 {q.reactionCount}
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
export function QuestionWritePage() {
  const { user, loading, error } = useAuth();
  return (
    <Frame title="질문하기" showCreate={false}>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <QuestionEditor key={user.id} ownerId={user.id} />
      ) : (
        <SupportSignIn redirectTo="/questions/write" />
      )}
    </Frame>
  );
}
export function QuestionEditor({
  ownerId,
  initial,
  onSaved,
  onCancel,
}: {
  ownerId: string;
  initial?: Question;
  onSaved?: (q: Question) => void;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [kind, setKind] = useState<"choice" | "text">(initial?.kind ?? "text");
  const [options, setOptions] = useState(initial?.options.length ? initial.options : ["", ""]);
  const [visibility, setVisibility] = useState<"public" | "private">(
    initial?.visibility ?? "public",
  );
  const [recipientId, setRecipient] = useState(initial?.recipientId ?? "");
  const [anonymous, setAnonymous] = useState(initial?.anonymous ?? true);
  const [consent, setConsent] = useState(false);
  const [question, setQuestion] = useState(initial);
  const unsaved = useUnsavedChanges(
    JSON.stringify({ title, body, kind, options, visibility, recipientId, anonymous }),
  );
  const save = useServerFn(api.saveQuestionFn);
  const counselors = useServerFn(api.listQuestionCounselorsFn);
  const choices = useQuestionsLoad(
    `qna-counselors:${ownerId}`,
    visibility === "private",
    () => counselors(),
    false,
  );
  const mutation = useSupportMutation(ownerId);
  const submit = (publish: boolean) => {
    const payload = {
      questionId: question?.id ?? null,
      title,
      body,
      kind,
      options: kind === "choice" ? options : [],
      visibility,
      recipientId: visibility === "private" ? recipientId || null : null,
      anonymous,
      publish,
      revision: question?.revision ?? 0,
    };
    void mutation.run(
      "qna-save",
      payload,
      (requestId) => save({ data: { ...payload, requestId } }),
      (q) => {
        unsaved.clear();
        setQuestion(q);
        announceCommunityChange();
        if (onSaved) onSaved(q);
        else if (publish) window.location.assign(`/questions/${q.id}`);
      },
    );
  };
  return (
    <form
      className={`${supportPanel} space-y-5`}
      onSubmit={(e) => {
        e.preventDefault();
        if (consent) submit(true);
      }}
    >
      <fieldset disabled={mutation.pending} className="space-y-5">
        <SupportFeedback {...mutation} />
        <label className="block space-y-1">
          <span>제목</span>
          <input
            required
            data-testid="qna-title-input"
            className={supportInput}
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="무엇이 궁금한가요?"
          />
        </label>
        <label className="block space-y-1">
          <span>질문 내용</span>
          <textarea
            required
            data-testid="qna-body-input"
            className={supportInput}
            rows={6}
            maxLength={5000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="상담사에게 전할 이야기를 적어주세요"
          />
        </label>
        <label className="block">
          답변 방식
          <select
            className={supportInput}
            value={kind}
            onChange={(e) => setKind(e.target.value as "choice" | "text")}
          >
            <option value="text">주관식</option>
            <option value="choice">객관식</option>
          </select>
        </label>
        {kind === "choice" && (
          <fieldset className="space-y-3">
            <legend>선택지</legend>
            {options.map((option, i) => (
              <div className="flex gap-2" key={i}>
                <input
                  className={supportInput}
                  required
                  aria-label={`선택지 ${i + 1}`}
                  maxLength={80}
                  value={option}
                  onChange={(e) =>
                    setOptions(options.map((x, j) => (j === i ? e.target.value : x)))
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  aria-label={`선택지 ${i + 1} 삭제`}
                  disabled={options.length <= 2}
                  onClick={() => setOptions(options.filter((_, j) => j !== i))}
                >
                  삭제
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              disabled={options.length >= 6}
              onClick={() => setOptions([...options, ""])}
            >
              선택지 추가
            </Button>
          </fieldset>
        )}
        <label className="block">
          공개 범위
          <select
            className={supportInput}
            value={visibility}
            onChange={(e) => {
              setVisibility(e.target.value as "public" | "private");
              setConsent(false);
            }}
          >
            <option value="public">모두에게 공개</option>
            <option value="private">지정 상담사에게만</option>
          </select>
        </label>
        {visibility === "private" && (
          <>
            <SupportLoadState {...choices} />
            <label className="block">
              받는 상담사
              <select
                className={supportInput}
                required
                value={recipientId}
                onChange={(e) => setRecipient(e.target.value)}
              >
                <option value="">상담사 선택</option>
                {choices.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.specialty}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label className="flex gap-2">
          <input
            type="checkbox"
            checked={anonymous}
            onChange={(e) => setAnonymous(e.target.checked)}
          />
          익명으로 게시
        </label>
        <div className="rounded-lg bg-muted p-3 text-sm space-y-2">
          <p>
            {visibility === "public"
              ? "질문과 답변이 모두에게 공개돼요. 연락처 등 개인정보는 적지 마세요."
              : "나와 지정한 상담사만 볼 수 있어요. 신고 처리 시 운영자가 확인할 수 있어요."}
          </p>
          <p>무료 질문이며 답변은 보장되지 않아요. 답변이 달리면 질문을 수정할 수 없어요.</p>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            확인했어요
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          {(!question || question.status === "draft") && (
            <Button
              type="button"
              variant="outline"
              disabled={mutation.pending || !title.trim() || !body.trim()}
              onClick={() => submit(false)}
            >
              임시저장
            </Button>
          )}
          <Button disabled={mutation.pending || !consent}>
            {mutation.pending
              ? "저장 중…"
              : question?.status === "open"
                ? "수정 저장"
                : "질문 올리기"}
          </Button>
          {question && (
            <a className="self-center underline text-sm" href={`/questions/${question.id}`}>
              저장한 질문 보기
            </a>
          )}
          {onCancel && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (unsaved.confirmDiscard()) onCancel();
              }}
            >
              수정 닫기
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
export function QuestionDetailPage({
  questionId,
  listSearch = {},
}: {
  questionId: string;
  listSearch?: Record<string, unknown>;
}) {
  const { user, loading } = useAuth();
  return (
    <Frame title="고민 상담" listReturnTo={questionListHref(listSearch)}>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : (
        <QuestionDetailView
          key={`${questionId}:${user?.id ?? "guest"}`}
          questionId={questionId}
          ownerId={user?.id ?? null}
          loginReturnTo={questionDetailHref(questionId, listSearch)}
          listSearch={listSearch}
        />
      )}
    </Frame>
  );
}
function QuestionDetailView({
  questionId,
  ownerId,
  loginReturnTo,
  listSearch,
}: {
  questionId: string;
  ownerId: string | null;
  loginReturnTo: string;
  listSearch: Record<string, unknown>;
}) {
  const pub = useServerFn(api.getQuestionFn);
  const signed = useServerFn(api.getSignedQuestionFn);
  const state = useQuestionsLoad(`question:${questionId}:${ownerId}`, true, () =>
    (ownerId ? signed : pub)({ data: { questionId } }),
  );
  const [editing, setEditing] = useState<Question | null>(null);
  const [confirm, setConfirm] = useState<"close" | "delete" | null>(null);
  const [report, setReport] = useState<{ answerId: string | null } | null>(null);
  const [reason, setReason] = useState("");
  const [answer, setAnswer] = useState("");
  const [choice, setChoice] = useState<number | null>(null);
  const [answerConsent, setAnswerConsent] = useState(false);
  const unsavedAnswer = useUnsavedChanges(JSON.stringify({ body: answer, choice }));
  const mutation = useSupportMutation(ownerId ?? "guest");
  const statusFn = useServerFn(api.setQuestionStatusFn);
  const answerFn = useServerFn(api.answerQuestionFn);
  const likeFn = useServerFn(api.reactQuestionFn);
  const reportFn = useServerFn(api.reportQuestionFn);
  const q = state.data?.question;
  return (
    <>
      <SupportLoadState {...state} />
      <SupportFeedback {...mutation} />
      {editing && ownerId && (
        <>
          <QuestionEditor
            ownerId={ownerId}
            initial={editing}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              changed(state.reload);
            }}
          />
        </>
      )}
      {state.data && q && (
        <>
          {!editing && (
            <>
              <article className={supportPanel}>
                <p className="text-sm text-muted-foreground">
                  {q.authorLabel} · {date(q.createdAt)} ·{" "}
                  {q.visibility === "private" ? "지정 상담사에게만" : "공개"}
                </p>
                <h2 className="text-xl font-semibold break-words">{q.title}</h2>
                <p className="whitespace-pre-wrap break-words" data-testid="qna-question-body">
                  {q.body}
                </p>
                <p className="text-sm">{status(q)}</p>
                {q.kind === "choice" && <ChoiceResults detail={state.data} />}
                <div className="flex flex-wrap gap-2">
                  {ownerId && q.status !== "draft" && !q.hidden && (
                    <>
                      <Button
                        variant="outline"
                        disabled={mutation.pending}
                        onClick={() =>
                          void mutation.run(
                            "qna-like",
                            { questionId, liked: !q.liked },
                            () => likeFn({ data: { questionId, liked: !q.liked } }),
                            () => changed(state.reload),
                          )
                        }
                      >
                        {q.liked ? "공감 취소" : "공감"} {q.reactionCount}
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setReport({ answerId: null });
                          setReason("");
                        }}
                      >
                        신고
                      </Button>
                    </>
                  )}
                  {q.isOwner && (
                    <>
                      {q.canEdit && (
                        <Button variant="outline" onClick={() => setEditing(q)}>
                          수정
                        </Button>
                      )}
                      {q.status === "open" && (
                        <Button variant="outline" onClick={() => setConfirm("close")}>
                          마감
                        </Button>
                      )}
                      <Button variant="ghost" onClick={() => setConfirm("delete")}>
                        삭제
                      </Button>
                    </>
                  )}
                </div>
              </article>
              {confirm && (
                <div
                  role="alertdialog"
                  aria-label={confirm === "delete" ? "질문 삭제 확인" : "질문 마감 확인"}
                  className={supportPanel}
                >
                  <p>
                    {confirm === "delete"
                      ? "질문과 답변이 더 이상 보이지 않아요. 삭제할까요?"
                      : "추가 답변을 받지 않고 마감할까요?"}
                  </p>
                  <div className="flex gap-3">
                    <Button
                      disabled={mutation.pending}
                      onClick={() =>
                        void mutation.run(
                          "qna-status",
                          { questionId, action: confirm, revision: q.revision },
                          (requestId) =>
                            statusFn({
                              data: {
                                questionId,
                                action: confirm,
                                revision: q.revision,
                                requestId,
                              },
                            }),
                          () => {
                            if (confirm === "delete")
                              window.location.assign("/questions?scope=mine");
                            else {
                              setConfirm(null);
                              changed(state.reload);
                            }
                          },
                        )
                      }
                    >
                      {confirm === "delete" ? "질문 삭제" : "질문 마감"}
                    </Button>
                    <Button variant="outline" onClick={() => setConfirm(null)}>
                      취소
                    </Button>
                  </div>
                </div>
              )}
              <section className="space-y-3">
                <h2 className="text-lg font-semibold">상담사 답변 {q.answerCount}</h2>
                {state.data.answers.map((a) => (
                  <article key={a.id} className={supportPanel}>
                    <a className="font-semibold underline" href={`/counselors/${a.counselorId}`}>
                      {a.counselorName}
                    </a>
                    <p className="text-xs text-muted-foreground">
                      {a.specialty} · {date(a.createdAt)}
                    </p>
                    {a.choice !== null && <p className="font-medium">{q.options[a.choice]}</p>}
                    <p className="whitespace-pre-wrap break-words">{a.body}</p>
                    <QuestionCounselorPreview
                      counselorId={a.counselorId}
                      returnTo={`/questions/${questionId}`}
                    />
                    {ownerId && !q.hidden && (
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setReport({ answerId: a.id });
                          setReason("");
                        }}
                      >
                        답변 신고
                      </Button>
                    )}
                  </article>
                ))}
                {q.answerCount === 0 && (
                  <p className="text-sm text-muted-foreground">아직 답변이 없어요.</p>
                )}
              </section>
              {state.data.canAnswer && (
                <form
                  className={supportPanel}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!answerConsent) return;
                    const payload = {
                      questionId,
                      choice: q.kind === "choice" ? choice : null,
                      body: answer,
                    };
                    void mutation.run(
                      "qna-answer",
                      payload,
                      (requestId) => answerFn({ data: { ...payload, requestId } }),
                      () => {
                        unsavedAnswer.clear(JSON.stringify({ body: "", choice: null }));
                        setAnswer("");
                        setChoice(null);
                        setAnswerConsent(false);
                        changed(state.reload);
                      },
                    );
                  }}
                >
                  <h2 className="font-semibold">답변하기</h2>
                  {q.kind === "choice" && (
                    <fieldset className="space-y-2">
                      <legend>선택지</legend>
                      {q.options.map((o, i) => (
                        <label key={i} className="flex gap-2">
                          <input
                            required
                            disabled={mutation.pending}
                            type="radio"
                            name="qna-answer-choice"
                            checked={choice === i}
                            onChange={() => setChoice(i)}
                          />
                          {o}
                        </label>
                      ))}
                    </fieldset>
                  )}
                  <label className="block">
                    {q.kind === "choice" ? "덧붙일 말 (선택)" : "답변"}
                    <textarea
                      data-testid="qna-answer-input"
                      disabled={mutation.pending}
                      required={q.kind === "text"}
                      className={supportInput}
                      rows={4}
                      maxLength={3000}
                      value={answer}
                      onChange={(e) => setAnswer(e.target.value)}
                    />
                  </label>
                  <label className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={answerConsent}
                      onChange={(e) => setAnswerConsent(e.target.checked)}
                    />
                    제출한 답변은 수정할 수 없어요. 확인했어요.
                  </label>
                  <Button disabled={mutation.pending || !answerConsent}>답변 등록</Button>
                </form>
              )}
              {state.data.hasAnswered && <p className="text-sm">답변을 등록했어요.</p>}
              {q.status !== "draft" && !q.hidden && (
                <QuestionComments
                  questionId={questionId}
                  ownerId={ownerId}
                  listSearch={listSearch}
                />
              )}
            </>
          )}
          {report && (
            <form
              className={supportPanel}
              onSubmit={(e) => {
                e.preventDefault();
                const payload = { questionId, answerId: report.answerId, reason };
                void mutation.run(
                  "qna-report",
                  payload,
                  (requestId) => reportFn({ data: { ...payload, requestId } }),
                  () => {
                    setReport(null);
                    setReason("");
                  },
                );
              }}
            >
              <label className="block">
                신고 사유
                <textarea
                  autoFocus
                  required
                  minLength={5}
                  maxLength={500}
                  className={supportInput}
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <p className="text-sm text-muted-foreground">
                신고 내용과 해당 질문·답변을 운영자가 확인해요.
              </p>
              <div className="flex gap-2">
                <Button disabled={mutation.pending}>신고 접수</Button>
                <Button type="button" variant="outline" onClick={() => setReport(null)}>
                  취소
                </Button>
              </div>
            </form>
          )}
        </>
      )}
      {!ownerId && <SupportSignIn redirectTo={loginReturnTo} />}
    </>
  );
}
export function ChoiceResults({ detail }: { detail: QuestionDetail }) {
  return (
    <div className="space-y-3" aria-label="선택지 응답 집계">
      {detail.choices.map((c) => (
        <div key={c.index}>
          <div className="flex justify-between gap-3 text-sm">
            <span className="min-w-0 flex-1 break-words">{c.label}</span>
            <span className="shrink-0">
              {questionPercent(c.count, detail.question.answerCount)}% · {c.count}명
            </span>
          </div>
          <progress
            aria-label={c.label}
            max={Math.max(1, detail.question.answerCount)}
            value={c.count}
            className="w-full accent-primary"
          />
        </div>
      ))}
    </div>
  );
}
export function QuestionAdminPage() {
  const access = useAdminAccess();
  return (
    <Frame title="질문 신고 관리">
      {access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : !access.signedIn ? (
        <SupportSignIn redirectTo="/admin/questions" />
      ) : !access.isAdmin || !access.sessionVerified ? (
        <p role="alert">관리자 권한이 필요해요.</p>
      ) : (
        <QuestionReports key={access.userId} ownerId={access.userId!} />
      )}
    </Frame>
  );
}
function QuestionReports({ ownerId }: { ownerId: string }) {
  const [page, setPage] = useState(1);
  const list = useServerFn(api.listQuestionReportsFn);
  const state = useQuestionsLoad(`qna-reports:${ownerId}:${page}`, true, () =>
    list({ data: { page } }),
  );
  return (
    <>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          {state.data.items.map((r) => (
            <QuestionReportRow key={r.id} row={r} ownerId={ownerId} reload={state.reload} />
          ))}
          {state.data.total === 0 && <p>접수된 신고가 없어요.</p>}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </>
  );
}
function QuestionReportRow({
  row,
  ownerId,
  reload,
}: {
  row: QuestionReport;
  ownerId: string;
  reload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState<QuestionDetail | null>(null);
  const mutation = useSupportMutation(ownerId);
  const inspect = useServerFn(api.inspectQuestionFn);
  const moderate = useServerFn(api.moderateQuestionFn);
  return (
    <section className={supportPanel}>
      <p>
        {row.answerId ? "답변 신고" : "질문 신고"} ·{" "}
        {row.visibility === "private" ? "비공개" : "공개"} ·{" "}
        {row.status === "open" ? "접수" : "처리됨"} {row.hidden ? "· 숨김" : ""}
      </p>
      <p className="whitespace-pre-wrap break-words">{row.reason}</p>
      <label className="block">
        처리·열람 사유
        <textarea
          className={supportInput}
          minLength={5}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <SupportFeedback {...mutation} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={mutation.pending || reason.trim().length < 5}
          onClick={() =>
            void mutation.run(
              "qna-inspect",
              { questionId: row.questionId, reason },
              () => inspect({ data: { questionId: row.questionId, reason } }),
              setDetail,
            )
          }
        >
          내용 확인
        </Button>
        <Button
          disabled={mutation.pending || reason.trim().length < 5 || row.deleted}
          onClick={() => {
            const payload = {
              reportId: row.id,
              hidden: !row.hidden,
              reason,
              revision: row.revision,
            };
            void mutation.run(
              "qna-moderate",
              payload,
              (requestId) => moderate({ data: { ...payload, requestId } }),
              () => {
                setDetail(null);
                changed(reload);
              },
            );
          }}
        >
          {row.hidden ? "복원" : "숨김"}
        </Button>
      </div>
      {detail && (
        <div className="space-y-3 rounded-lg border p-3">
          <p className="font-medium">신고 당시 내용</p>
          <p className="whitespace-pre-wrap break-words">
            {detail.reportedItems?.find((item) => item.id === row.id)?.text}
          </p>
          <p className="font-medium">현재 내용</p>
          <h3 className="font-semibold break-words">{detail.question.title}</h3>
          <p className="whitespace-pre-wrap break-words">{detail.question.body}</p>
          {detail.answers.map((a) => (
            <p key={a.id} className="whitespace-pre-wrap break-words">
              {a.counselorName}: {a.choice === null ? "" : detail.question.options[a.choice]}{" "}
              {a.body} {a.hidden ? "(숨김)" : ""}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
