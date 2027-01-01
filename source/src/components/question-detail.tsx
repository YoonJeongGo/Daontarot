import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useQuestionsLoad } from "@/lib/use-questions-load";
import { refreshCommunity } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/questions.functions";
import {
  questionPercent,
  questionStatusLabel,
  type Question,
  type QuestionDetail,
} from "@/lib/questions";
import { Button } from "./ui/button";
import { QuestionCounselorPreview } from "./question-connections";
import { QuestionComments } from "./question-comments";
import { questionDetailHref, questionListHref } from "@/lib/question-list-navigation";
import {
  SupportLoadState,
  SupportFeedback,
  SupportSignIn,
  supportInput,
  supportPanel,
} from "./support-ui";
import { QuestionFrame } from "./question-frame";
import { questionDate } from "@/lib/community-dates";
import { QuestionEditor } from "./question-editor";

export function QuestionDetailPage({
  questionId,
  listSearch = {},
}: {
  questionId: string;
  listSearch?: Record<string, unknown>;
}) {
  const { user, loading } = useAuth();
  return (
    <QuestionFrame title="고민 상담" listReturnTo={questionListHref(listSearch)}>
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
    </QuestionFrame>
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
              refreshCommunity(state.reload);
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
                  {q.authorLabel} · {questionDate(q.createdAt)} ·{" "}
                  {q.visibility === "private" ? "지정 상담사에게만" : "공개"}
                </p>
                <h2 className="text-xl font-semibold break-words">{q.title}</h2>
                <p className="whitespace-pre-wrap break-words" data-testid="qna-question-body">
                  {q.body}
                </p>
                <p className="text-sm">{questionStatusLabel(q)}</p>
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
                            () => refreshCommunity(state.reload),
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
                              refreshCommunity(state.reload);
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
                      {a.specialty} · {questionDate(a.createdAt)}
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
                        refreshCommunity(state.reload);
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
