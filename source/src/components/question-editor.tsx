import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useQuestionsLoad } from "@/lib/use-questions-load";
import { announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/questions.functions";
import { type Question } from "@/lib/questions";
import { Button } from "./ui/button";
import {
  AuthConnectionRetry,
  SupportLoadState,
  SupportFeedback,
  SupportSignIn,
  supportInput,
  supportPanel,
} from "./support-ui";
import { QuestionFrame } from "./question-frame";

export function QuestionWritePage() {
  const { user, loading, error } = useAuth();
  return (
    <QuestionFrame title="질문하기" showCreate={false}>
      {loading ? (
        <p role="status">계정 확인 중</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <QuestionEditor key={user.id} ownerId={user.id} />
      ) : (
        <SupportSignIn redirectTo="/questions/write" />
      )}
    </QuestionFrame>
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
