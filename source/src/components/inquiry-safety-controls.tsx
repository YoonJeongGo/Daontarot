import { useEffect, useRef, useState } from "react";
import { Flag } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { safeActionError } from "@/lib/action-error";
import {
  getInquiryRestrictionFn,
  reportInquiryMessageFn,
  restrictInquiryPeerFn,
} from "@/lib/inquiry-chat.functions";

import type { InquiryMessage } from "@/lib/inquiry-chat";
import { Button } from "./ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

export function PeerRestriction({
  actorId,
  roomId,
  restrictedByMe,
  onChange,
}: {
  actorId: string;
  roomId: string;
  restrictedByMe: boolean;
  onChange: () => void;
}) {
  const get = useServerFn(getInquiryRestrictionFn);
  const restrict = useServerFn(restrictInquiryPeerFn);
  const mutation = useSupportMutation(actorId);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState<{
    restricted: boolean;
    reason: string;
    revision: number;
  } | null>(null);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const completedReads = useRef(0);
  const checkAfter = useRef(0);
  const state = useCommunityLoad(
    `inquiry-peer-limit:${actorId}:${roomId}`,
    !mutation.pending,
    async () => {
      const result = await get({ data: { roomId } });
      if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
      if (
        typeof result.restricted !== "boolean" ||
        !Number.isSafeInteger(result.revision) ||
        result.revision < 0
      )
        throw new Error("현재 제한 상태를 확인하지 못했어요.");
      return { ...result, read: ++completedReads.current };
    },
    true,
    false,
    () => "현재 제한 상태를 확인하지 못했어요. 다시 불러와 주세요.",
  );
  const reloadRestriction = state.reload;
  useEffect(() => reloadRestriction(), [restrictedByMe, reloadRestriction]);
  useEffect(() => {
    if (state.data && state.data.read > checkAfter.current) setNeedsCheck(false);
  }, [state.data]);
  const confirmChange = () => {
    if (
      !confirmation ||
      mutation.pending ||
      needsCheck ||
      state.loading ||
      state.error ||
      state.data?.revision !== confirmation.revision
    )
      return;
    const change = confirmation;
    setConfirmation(null);
    setNotice(null);
    void mutation.run(
      `inquiry-restrict:${roomId}`,
      change,
      async () => {
        try {
          const result = await restrict({ data: { roomId, ...change } });
          if (result.actorId !== actorId || result.revision !== change.revision + 1)
            throw new Error("변경 결과를 다시 확인해 주세요.");
          return result;
        } catch (error) {
          checkAfter.current = completedReads.current;
          setNeedsCheck(true);
          throw error;
        }
      },
      () => {
        setReason("");
        setNotice(change.restricted ? "수신을 제한했어요." : "내 수신 제한을 해제했어요.");
        state.reload();
        onChange();
      },
    );
  };
  return (
    <details className="space-y-3 rounded-xl border p-4">
      <summary className="cursor-pointer py-2 text-sm font-medium">메시지 수신 제한</summary>
      <p className="text-xs text-muted-foreground">
        상대방의 이 문의방 발신을 제한하거나 내가 건 제한을 해제합니다. 예약 차단과 별개이며 대화
        열람·예약 취소·고객지원은 유지됩니다. 관리자 제한은 관리자 검토로만 해제됩니다.
      </p>
      {notice && (
        <p role="status" data-testid="inquiry-restriction-notice">
          {notice}
        </p>
      )}
      {mutation.pending && <p role="status">변경 중</p>}
      {needsCheck && <p role="status">현재 제한 상태를 다시 확인해 주세요.</p>}
      {state.error ? (
        <CatalogFailure
          message={notice ? "변경은 저장됐어요. 현재 상태를 다시 불러와 주세요." : state.error}
          retry={state.reload}
        />
      ) : (
        state.data?.actorId === actorId && (
          <>
            <p className="text-sm" data-testid="inquiry-restriction-status">
              내 수신 제한: {state.data.restricted ? "사용 중" : "사용 안 함"}
            </p>
            <label className="block space-y-2 text-sm">
              제한 또는 해제 사유
              <input
                className={catalogFieldClass}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <Button
              ref={actionRef}
              variant="outline"
              disabled={mutation.pending || needsCheck || state.loading || !reason.trim()}
              onClick={() => {
                if (!state.data) return;
                setConfirmation({
                  restricted: !state.data.restricted,
                  reason: reason.trim(),
                  revision: state.data.revision,
                });
              }}
            >
              {state.data.restricted ? "내가 설정한 제한 해제" : "상대 메시지 제한"}
            </Button>
            <Button variant="outline" disabled={mutation.pending} onClick={state.reload}>
              제한 상태 새로고침
            </Button>
          </>
        )
      )}
      {mutation.error && <CatalogFailure message={safeActionError(new Error(mutation.error))} />}
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent
          className="max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            const action = actionRef.current;
            if (action?.isConnected && !action.disabled) {
              event.preventDefault();
              action.focus();
            }
          }}
        >
          <AlertDialogTitle>
            {confirmation?.restricted ? "상대 메시지를 제한할까요?" : "내 수신 제한을 해제할까요?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {confirmation?.restricted
              ? "이 문의방에서 상대방이 보내는 새 메시지를 제한해요. 이전 대화와 예약은 유지돼요."
              : "내가 설정한 제한을 해제해요. 상대방이나 관리자가 설정한 제한은 따로 적용돼요."}
          </AlertDialogDescription>
          {confirmation && state.data?.revision !== confirmation.revision && (
            <p role="status">상태가 바뀌었어요. 닫고 현재 상태를 확인해 주세요.</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              disabled={
                mutation.pending ||
                needsCheck ||
                state.loading ||
                !!state.error ||
                state.data?.revision !== confirmation?.revision
              }
              onClick={confirmChange}
            >
              {confirmation?.restricted ? "제한하기" : "해제하기"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </details>
  );
}
export function ReportInquiry({
  actorId,
  roomId,
  message,
}: {
  actorId: string;
  roomId: string;
  message: InquiryMessage;
}) {
  const [reason, setReason] = useState<"harassment" | "privacy" | "spam" | "other">("harassment");
  const [detail, setDetail] = useState("");
  const [reported, setReported] = useState(false);
  const mutation = useSupportMutation(actorId);
  const report = useServerFn(reportInquiryMessageFn);
  const submit = () =>
    void mutation.run(
      `inquiry-report:${roomId}:${message.seq}`,
      { reason, detail },
      async () => {
        const result = await report({ data: { roomId, messageSeq: message.seq, reason, detail } });
        if (result.actorId !== actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      () => setReported(true),
    );
  return (
    <details className="group max-w-sm space-y-2 text-xs open:my-2 open:rounded-xl open:border open:p-3">
      <summary
        title="메시지 신고"
        className="absolute right-0 top-0 flex size-9 cursor-pointer list-none items-center justify-center rounded-xl text-muted-foreground hover:bg-secondary hover:text-foreground group-open:static group-open:w-fit group-open:gap-2"
      >
        <Flag aria-hidden="true" className="size-3.5" />
        <span className="sr-only group-open:not-sr-only">메시지 신고</span>
      </summary>
      {reported ? (
        <p role="status">신고를 접수했어요. 검토 후 조치하며 예약은 유지돼요.</p>
      ) : (
        <>
          <label className="block">
            신고 이유
            <select
              className={catalogFieldClass}
              value={reason}
              onChange={(e) => setReason(e.target.value as typeof reason)}
            >
              <option value="harassment">괴롭힘</option>
              <option value="privacy">개인정보 노출</option>
              <option value="spam">광고·도배</option>
              <option value="other">기타</option>
            </select>
          </label>
          <label className="block">
            신고 설명 (선택)
            <textarea
              className={catalogFieldClass}
              maxLength={500}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
            />
          </label>
          <Button size="sm" variant="outline" disabled={mutation.pending} onClick={submit}>
            신고 접수
          </Button>
        </>
      )}
      {mutation.error && <CatalogFailure message={safeActionError(new Error(mutation.error))} />}
    </details>
  );
}
