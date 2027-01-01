import { useState } from "react";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/question-recruitment.functions";
import * as old from "@/lib/question-workflows.functions";
import { qwrCreateSchema, type QwrOptions } from "@/lib/question-recruitment";
import { Button } from "./ui/button";
import { SupportFeedback, supportInput, supportPanel } from "./support-ui";

export function CreateRequest({
  owner,
  options,
  onCreated,
}: {
  owner: string;
  options: QwrOptions;
  onCreated: (id: string) => void;
}) {
  const [mode, setMode] = useState<"private" | "public" | "">(""),
    [ticketId, setTicket] = useState(""),
    [counselorId, setCounselor] = useState(""),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [kind, setKind] = useState<"text" | "choice">("text"),
    [text, setText] = useState(""),
    [ack, setAck] = useState(false),
    [error, setError] = useState<string | null>(null);
  const mutation = useSupportMutation(owner),
    ticket = options.tickets.find((t) => t.id === ticketId);
  const unsaved = useUnsavedChanges(
    JSON.stringify({ mode, ticketId, counselorId, title, body, kind, text, ack }),
  );
  return (
    <form
      className={supportPanel}
      data-testid="recruitment-create"
      onSubmit={(e) => {
        e.preventDefault();
        const payload = {
          ticketId,
          title,
          body,
          kind,
          options:
            kind === "choice"
              ? text
                  .split("\n")
                  .map((x) => x.trim())
                  .filter(Boolean)
              : [],
        };
        if (
          !mode ||
          !qwrCreateSchema.safeParse({ ...payload, requestId: crypto.randomUUID() }).success ||
          !ticket ||
          ticket.scope !== mode ||
          (mode === "private" && !counselorId) ||
          (mode === "public" && !ack)
        ) {
          setError("의뢰 방식·이용권·질문을 확인해 주세요.");
          return;
        }
        setError(null);
        void mutation.run(
          "qwr-create",
          { ...payload, mode, counselorId },
          async (requestId) => {
            const result =
              mode === "public"
                ? await api.qwrCreateFn({ data: { ...payload, requestId } })
                : await old.qwfCreateFn({ data: { ...payload, counselorId, requestId } });
            if (!result.item) throw new Error("의뢰를 확인하지 못했어요.");
            return { id: result.item.id };
          },
          (r) => {
            setTitle("");
            setBody("");
            setText("");
            unsaved.clear();
            onCreated(r.id);
          },
        );
      }}
    >
      <h2 className="font-semibold">새 의뢰</h2>
      <SupportFeedback {...mutation} />
      {error && <p role="alert">{error}</p>}
      <fieldset
        disabled={mutation.pending || !options.enabled || options.kind !== "customer"}
        className="space-y-3 min-w-0"
      >
        <label className="block">
          의뢰 방식
          <select
            className={supportInput}
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as typeof mode);
              setTicket("");
              setAck(false);
            }}
            required
          >
            <option value="">선택</option>
            <option value="public">공개 모집</option>
            <option value="private">지정 비공개</option>
          </select>
        </label>
        <label className="block">
          이용권
          <select
            className={supportInput}
            value={ticketId}
            onChange={(e) => setTicket(e.target.value)}
            required
          >
            <option value="">선택</option>
            {options.tickets
              .filter((t) => t.scope === mode && t.state === "available")
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} v{t.version} · {t.targetCount}명 · {t.deadlineMinutes}분
                </option>
              ))}
          </select>
        </label>
        {mode === "private" && (
          <label className="block">
            상담사
            <select
              className={supportInput}
              value={counselorId}
              onChange={(e) => setCounselor(e.target.value)}
              required
            >
              <option value="">선택</option>
              {options.counselors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.alias}
                </option>
              ))}
            </select>
          </label>
        )}
        {ticket && (
          <p className="text-sm">
            목표 {ticket.targetCount}명 · 기한 {ticket.deadlineMinutes}분 · 첫 답변에 이용권 1장을
            사용해요. 답변이 없을 때만 마감·만료 시 돌아와요.
          </p>
        )}
        <label className="block">
          질문 유형
          <select
            className={supportInput}
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="text">서술형</option>
            <option value="choice">선택형</option>
          </select>
        </label>
        <label className="block">
          제목
          <input
            className={supportInput}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            required
          />
        </label>
        <label className="block">
          질문 내용
          <textarea
            className={supportInput}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            maxLength={5000}
            required
          />
        </label>
        {kind === "choice" && (
          <label className="block">
            선택지
            <textarea
              className={supportInput}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              required
            />
            <span className="text-sm">한 줄에 하나씩, 서로 다른 2~6개</span>
          </label>
        )}
        {mode === "public" ? (
          <label className="flex gap-2 items-start">
            <input
              type="checkbox"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
              required
            />
            <span>질문과 답변을 공개해요. 참여 후에는 질문을 바꿀 수 없어요.</span>
          </label>
        ) : mode === "private" ? (
          <p className="text-sm">나와 지정 상담사만 본문·답변을 볼 수 있어요.</p>
        ) : null}
        <Button type="submit" variant="gold">
          의뢰 보내기
        </Button>
      </fieldset>
      {!options.enabled && <p role="status">현재 의뢰를 접수하지 않아요.</p>}
      {options.kind !== "customer" && <p>질문 작성은 고객 계정에서 이용할 수 있어요.</p>}
    </form>
  );
}
