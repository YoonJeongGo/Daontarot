import { useState } from "react";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/question-recruitment.functions";
import { qwrStatus, type QwrPublic } from "@/lib/question-recruitment";
import { qwfEventLabel } from "@/lib/question-workflows";
import { Button } from "./ui/button";
import { SupportFeedback, supportInput, supportPanel } from "./support-ui";
import { QuestionCounselorPreview } from "./question-connections";
import { requestDate } from "@/lib/community-dates";

export function PublicRequest({
  item,
  owner,
  enabled,
  counselors,
  reload,
  returnTo,
}: {
  item: QwrPublic;
  owner: string | null;
  enabled: boolean;
  counselors: { id: string; alias: string }[];
  reload: () => void;
  returnTo?: string;
}) {
  const [profile, setProfile] = useState(""),
    [answer, setAnswer] = useState(""),
    [choice, setChoice] = useState(""),
    [editing, setEditing] = useState(false),
    [editRevision, setEditRevision] = useState(item.revision),
    [title, setTitle] = useState(item.title),
    [body, setBody] = useState(item.body),
    [options, setOptions] = useState(item.options.join("\n"));
  const mutation = useSupportMutation(owner ?? "public");
  const unsaved = useUnsavedChanges(
    JSON.stringify({ answer, choice, editing, title, body, options }),
  );
  const act = (action: "join" | "answer" | "close") => {
    const payload = {
      id: item.id,
      action,
      expectedRevision: item.revision,
      counselorId: action === "join" ? profile : null,
      body: action === "answer" ? answer : "",
      choice: action === "answer" && item.kind === "choice" ? Number(choice) : null,
      reason: "",
    };
    void mutation.run(
      "qwr-" + item.id,
      payload,
      (requestId) => api.qwrActionFn({ data: { ...payload, requestId } }),
      () => {
        unsaved.clear(JSON.stringify({ answer: "", choice: "", editing, title, body, options }));
        setAnswer("");
        setChoice("");
        reload();
      },
    );
  };
  return (
    <article className={`${supportPanel} space-y-4`} data-testid={`recruitment-detail-${item.id}`}>
      <h2 className="text-xl font-bold">{item.title}</h2>
      <p>
        {item.hidden ? "공개 중단 · " : ""}
        {qwrStatus(item)} · {item.ownerAlias} · 정책 v{item.policyVersion}
      </p>
      <p>
        참여 {item.participantCount}/{item.targetCount}명 · 답변 {item.answerCount}개
      </p>
      <progress
        aria-label="답변 진행률"
        max={item.targetCount}
        value={item.answerCount}
        className="w-full"
      />
      <p className="text-sm">기한 {requestDate(item.deadlineAt)}</p>
      <p className="whitespace-pre-wrap">{item.body}</p>
      {item.kind === "choice" && (
        <ol className="space-y-2">
          {item.options.map((o, i) => (
            <li key={i}>
              {o} · {item.choiceCounts[i] ?? 0}명 (
              {item.answerCount
                ? Math.round(((item.choiceCounts[i] ?? 0) / item.answerCount) * 100)
                : 0}
              %)
            </li>
          ))}
        </ol>
      )}
      <SupportFeedback {...mutation} />
      {item.ticketState && (
        <p>
          이용권{" "}
          {item.ticketState === "held"
            ? "답변 대기"
            : item.ticketState === "consumed"
              ? "사용 완료"
              : "사용 가능"}
        </p>
      )}
      {owner && item.canJoin && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act("join");
          }}
        >
          <fieldset className="space-y-3 min-w-0" disabled={mutation.pending || !enabled}>
            <label className="block">
              참여할 상담사
              <select
                className={supportInput}
                value={profile}
                onChange={(e) => setProfile(e.target.value)}
                required
              >
                <option value="">선택</option>
                {counselors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.alias}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm">내 상담사 프로필로 참여해요. 답변은 공개돼요.</p>
            <Button type="submit">참여 수락</Button>
          </fieldset>
        </form>
      )}
      {owner && item.canAnswer && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act("answer");
          }}
        >
          <fieldset className="space-y-3 min-w-0" disabled={mutation.pending || !enabled}>
            {item.kind === "choice" && (
              <label className="block">
                답변 선택
                <select
                  className={supportInput}
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                  required
                >
                  <option value="">선택</option>
                  {item.options.map((o, i) => (
                    <option key={i} value={i}>
                      {o}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block">
              답변 내용
              <textarea
                className={supportInput}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                maxLength={3000}
                rows={4}
                required={item.kind === "text"}
              />
            </label>
            <Button type="submit">답변 보내기</Button>
          </fieldset>
        </form>
      )}
      {item.isOwner && item.status !== "closed" && (
        <>
          <p className="text-sm">
            {item.answerCount
              ? "마감해도 답변과 사용 내역은 보관돼요."
              : "마감하면 이용권이 돌아와요."}
          </p>
          <Button
            variant="outline"
            disabled={mutation.pending || !enabled || item.hidden}
            onClick={() => act("close")}
          >
            의뢰 마감
          </Button>
        </>
      )}
      {item.canEdit && (
        <Button
          variant="outline"
          disabled={mutation.pending || !enabled}
          onClick={() => {
            if (!editing) {
              setTitle(item.title);
              setBody(item.body);
              setOptions(item.options.join("\n"));
              setEditRevision(item.revision);
            }
            setEditing(!editing);
          }}
        >
          {editing ? "수정 닫기" : "질문 수정"}
        </Button>
      )}
      {editing && item.canEdit && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const payload = {
              id: item.id,
              title,
              body,
              options:
                item.kind === "choice"
                  ? options
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean)
                  : [],
              expectedRevision: editRevision,
            };
            void mutation.run(
              "qwr-edit-" + item.id,
              payload,
              (requestId) => api.qwrEditFn({ data: { ...payload, requestId } }),
              () => {
                unsaved.clear(
                  JSON.stringify({ answer, choice, editing: false, title, body, options }),
                );
                setEditing(false);
                reload();
              },
            );
          }}
        >
          <fieldset disabled={mutation.pending || !enabled} className="space-y-3 min-w-0">
            <label className="block">
              수정 제목
              <input
                className={supportInput}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={120}
              />
            </label>
            <label className="block">
              수정 내용
              <textarea
                className={supportInput}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                required
                maxLength={5000}
              />
            </label>
            {item.kind === "choice" && (
              <label className="block">
                수정 선택지
                <textarea
                  className={supportInput}
                  value={options}
                  onChange={(e) => setOptions(e.target.value)}
                  required
                />
              </label>
            )}
            <Button type="submit">수정 저장</Button>
          </fieldset>
        </form>
      )}
      <section className="space-y-3">
        <h3 className="font-semibold">상담사 답변</h3>
        {!item.answers.length && <p>아직 답변이 없어요.</p>}
        {item.answers.map((a, i) => (
          <div key={i} className="rounded-lg border p-3 space-y-2">
            {a.counselor ? (
              <a href={"/counselors/" + a.counselor.id} className="underline">
                {a.counselor.name} · {a.counselor.specialty}
              </a>
            ) : (
              <p>공개되지 않은 상담사</p>
            )}
            {a.counselor && (
              <QuestionCounselorPreview counselorId={a.counselor.id} returnTo={returnTo} />
            )}
            {a.choice !== null && <p>{item.options[a.choice]}</p>}
            <p className="whitespace-pre-wrap">{a.body}</p>
            <time>{requestDate(a.createdAt)}</time>
          </div>
        ))}
      </section>
      {!!item.events?.length && (
        <details>
          <summary>처리 이력</summary>
          <ol>
            {item.events.map((e) => (
              <li key={e.id}>
                {(
                  {
                    join: "참여 수락",
                    answer: "답변 등록",
                    edit: "질문 수정",
                    hide: "공개 중단",
                    unhide: "공개 재개",
                  } as Record<string, string>
                )[e.kind] ??
                  qwfEventLabel[e.kind] ??
                  "처리"}{" "}
                · {requestDate(e.createdAt)}
              </li>
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}
