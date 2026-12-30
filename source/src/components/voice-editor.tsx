import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCatalogAlive } from "@/lib/use-catalog-alive";
import { useCommunityLoad } from "@/lib/use-community-load";
import {
  manageReplies,
  prompts,
  reply,
  VoiceError,
  type Answers,
  type ManagedReplies,
} from "@/lib/voice-samples";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

type Props = {
  actorId: string;
  counselorId: string;
  suspended: boolean;
  onState: (state: { dirty: boolean; pending: boolean }) => void;
};

export function VoiceEditor(props: Props) {
  const [open, setOpen] = useState(false);
  const result = useCommunityLoad(
    "edit-replies:" + props.actorId + ":" + props.counselorId,
    open,
    () => manageReplies(props.actorId, props.counselorId),
    false,
  );
  return (
    <section aria-label="첫 답변 관리" className="rounded-xl border border-gold/25 p-4 space-y-3">
      <h2 className="font-semibold">같은 고민, 다른 첫마디</h2>
      <p className="text-sm text-muted-foreground">
        가상 질문에 평소 상담 말투로 답해 주세요. 손님이 선생님 소개와 비교 화면에서 미리 읽어 봐요.
      </p>
      {!open ? (
        <Button variant="outlineGold" type="button" onClick={() => setOpen(true)}>
          첫 답변 관리
        </Button>
      ) : result.loading ? (
        <p role="status">답변을 불러오는 중…</p>
      ) : !result.data ? (
        <CatalogFailure
          message="답변을 불러오지 못했어요. 계정과 담당 선생님을 확인하세요."
          retry={result.reload}
        />
      ) : (
        <EditorForm {...props} initial={result.data} />
      )}
    </section>
  );
}

function EditorForm({
  actorId,
  counselorId,
  suspended,
  onState,
  initial,
}: Props & { initial: ManagedReplies }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.answers);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState(false);
  const [checked, setChecked] = useState(false);
  const lock = useRef(false);
  const alive = useCatalogAlive();
  const dirty = prompts.some((p) => (draft[p.id] || "") !== (saved.answers[p.id] || ""));
  useLayoutEffect(() => {
    onState({ dirty, pending: busy });
  }, [dirty, busy, onState]);
  useEffect(() => () => onState({ dirty: false, pending: false }), [onState]);
  const clean: Answers = {};
  for (const p of prompts) {
    const text = draft[p.id]?.trim();
    if (text) clean[p.id] = text;
  }
  const valid = Object.values(clean).every((t) => reply.safeParse(t).success);
  const withdrawing = !saved.canWrite || !Object.keys(clean).length;
  async function apply(read: boolean) {
    if (lock.current || suspended || (!read && (!checked || !valid || conflict))) return;
    lock.current = true;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const value = await manageReplies(
        actorId,
        counselorId,
        read ? undefined : { revision: saved.revision, answers: withdrawing ? {} : clean },
      );
      if (!alive.current) return;
      setSaved(value);
      const preserve = read && dirty && value.canWrite;
      if (!preserve) setDraft(value.answers);
      setConflict(false);
      setChecked(false);
      setStatus(
        read
          ? preserve
            ? "최신 공개본을 확인했어요. 작성 중인 내용은 그대로 두었어요."
            : "최신 내용을 불러왔어요."
          : withdrawing
            ? "첫 답변을 모두 내렸어요."
            : "공개용 첫 답변을 저장했어요.",
      );
    } catch (e) {
      if (alive.current) {
        setConflict(true);
        setError(
          e instanceof VoiceError
            ? e.message
            : "저장 여부를 확인하지 못했어요. 최신 내용을 다시 불러와 주세요.",
        );
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const savedCount = Object.keys(saved.answers).length;
  const actionable = saved.canWrite ? dirty : savedCount > 0;
  return (
    <fieldset disabled={busy || suspended} className="space-y-4">
      <legend className="sr-only">공개용 첫 답변 작성</legend>
      <p className="text-sm">등록된 답변 {savedCount}개 · 공개 중인 선생님 소개에만 보여요.</p>
      <p className="text-xs text-muted-foreground">
        {saved.canWrite
          ? "주제별로 한 줄에 10~160자까지 쓸 수 있어요. 비운 주제는 저장할 때 내립니다. 연락처·링크·실제 고객의 사연은 넣지 마세요."
          : "선생님 본인만 답변을 쓸 수 있어요. 관리자는 필요한 경우 전체를 내릴 수 있어요."}
      </p>
      {prompts.map((p) => {
        const text = draft[p.id] || "";
        const invalid = text.trim() && !reply.safeParse(text).success;
        if (!saved.canWrite && !text) return null;
        return (
          <div className="space-y-1" key={p.id}>
            <label className="block text-sm font-medium" htmlFor={"reply-" + p.id}>
              {p.label} · {p.question}
            </label>
            <textarea
              id={"reply-" + p.id}
              className={catalogFieldClass}
              rows={3}
              value={text}
              readOnly={!saved.canWrite}
              aria-invalid={!!invalid}
              aria-describedby={"count-" + p.id}
              onChange={(e) => {
                setDraft({ ...draft, [p.id]: e.target.value });
                setChecked(false);
                setStatus("");
              }}
            />
            <p
              id={"count-" + p.id}
              className={invalid ? "text-sm text-destructive" : "text-xs text-muted-foreground"}
            >
              {Array.from(text.trim()).length} / 160자{" "}
              {invalid && "· 10~160자 한 줄로 작성하세요. 링크와 연락처, 꺾쇠는 제외해 주세요."}
            </p>
          </div>
        );
      })}
      {dirty && savedCount > 0 && (
        <details>
          <summary className="cursor-pointer py-2 text-sm">저장된 답변과 대조하기</summary>
          {prompts.map((p) =>
            saved.answers[p.id] ? (
              <p className="py-1 text-sm [overflow-wrap:anywhere]" key={p.id}>
                {p.label} · {saved.answers[p.id]}
              </p>
            ) : null,
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDraft(saved.answers);
              setChecked(false);
              setStatus("");
            }}
          >
            저장된 답변으로 되돌리기
          </Button>
        </details>
      )}
      {actionable && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {withdrawing
            ? "모든 첫 답변을 내릴게요."
            : "개인정보 없이 가상 질문에 직접 쓴 답변입니다. 공개할 내용을 확인했어요."}
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {conflict ? (
        <Button type="button" variant="outline" onClick={() => apply(true)}>
          최신 답변 확인
        </Button>
      ) : (
        (saved.canWrite || actionable) && (
          <Button
            type="button"
            variant={withdrawing ? "outline" : "gold"}
            disabled={!actionable || !checked || !valid}
            onClick={() => apply(false)}
          >
            {busy
              ? "처리 중…"
              : withdrawing && actionable
                ? "첫 답변 모두 내리기"
                : "첫 답변 공개 저장"}
          </Button>
        )
      )}
      {status && (
        <p role="status" className="text-sm">
          {status}
        </p>
      )}
    </fieldset>
  );
}
