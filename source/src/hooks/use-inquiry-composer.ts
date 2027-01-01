import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { sendInquiryMessageFn } from "@/lib/inquiry-chat.functions";
import type { InquiryRoom } from "@/lib/inquiry-chat";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { safeActionError } from "@/lib/action-error";

export const INQUIRY_BODY_LIMIT = 4000;
const knownSendErrors = new Set([
  "전송 실패",
  "현재 이용할 수 없는 상담사 또는 문의입니다.",
  "계정이 변경되었습니다.",
  "메시지나 요청이 많습니다. 잠시 후 다시 시도해주세요.",
  "이 문의방의 메시지 전송이 제한되었습니다. 이전 대화와 예약 권리는 유지되며 고객센터를 이용할 수 있습니다.",
  "담당 계정이 변경되어 새 문의 연결을 확인해야 합니다. 고객센터에 문의해주세요.",
  "같은 전송 번호가 다른 내용에 사용되었습니다. 입력을 확인해주세요.",
]);
function sendErrorText(error: string) {
  return knownSendErrors.has(error)
    ? error
    : safeActionError(
        new Error(error),
        "전송을 확인하지 못했어요. 작성한 메시지를 다시 보내주세요.",
      );
}

/** Keep drafts and focus scoped to the conversation, even while its room reloads. */
export function useInquiryComposer(
  actorId: string,
  roomId: string,
  room: Pick<InquiryRoom, "canSend"> | null,
  onSent: () => void,
) {
  const send = useServerFn(sendInquiryMessageFn);
  const mutation = useSupportMutation(actorId);
  const [body, setBody] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const restoreInput = useRef(false);
  const [sentSeq, setSentSeq] = useState(0);
  const unsaved = useUnsavedChanges(body);
  const hasRoom = !!room;
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    if (body) field.style.height = field.scrollHeight + 2 + "px";
  }, [body, hasRoom]);
  useEffect(() => {
    if (mutation.pending || !restoreInput.current) return;
    restoreInput.current = false;
    if (document.activeElement === document.body || document.activeElement === input.current)
      input.current?.focus({ preventScroll: true });
  }, [mutation.pending]);
  const insertExample = (example: string) => {
    if (body || mutation.pending || !room?.canSend) return;
    setBody(example);
    input.current?.focus({ preventScroll: true });
  };
  const tooLong = body.length > INQUIRY_BODY_LIMIT;
  const canSubmit = !tooLong && !!body.trim() && !mutation.pending && !!room?.canSend;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    restoreInput.current = event.currentTarget.contains(document.activeElement);
    void mutation.run(
      `inquiry-message:${roomId}`,
      { body: body.trim() },
      async (requestId) => {
        const result = await send({
          data: { roomId, body: body.trim(), requestId, expectedActorId: actorId },
        });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        if (!Number.isSafeInteger(result.seq) || result.seq < 1) throw new Error("전송 실패");
        return result;
      },
      (receipt) => {
        setSentSeq(receipt.seq);
        unsaved.clear("");
        setBody("");

        onSent();
      },
    );
  };

  const edit = (value: string) => {
    setBody(value);
    if (mutation.error) mutation.clear();
  };
  return {
    input,
    body,
    edit,
    sentSeq,
    tooLong,
    canSubmit,
    submit,
    insertExample,
    pending: mutation.pending,
    error: mutation.error ? sendErrorText(mutation.error) : null,
  };
}
