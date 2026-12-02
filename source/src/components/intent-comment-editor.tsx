import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { SupportFeedback, supportInput } from "./support-ui";
import type { IntentComment } from "@/lib/intents";
import { intentCommentFn } from "@/lib/intents.functions";
import {
  classifyIntentCommentFailure,
  safeIntentCommentError,
} from "@/lib/intent-comment-feedback";
import { clearSupportRequest, supportRequestId } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { useIntentCommentLeave } from "@/lib/use-intent-comment-leave";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./ui/alert-dialog";

export type IntentCommentControl = {
  confirmTransition: () => boolean;
  focus: () => void;
};
export type IntentCommentWork = "idle" | "sending" | "unknown";

type Attempt = {
  postId: string;
  id: string | null;
  parentId: string | null;
  body: string;
  delete: false;
  revision: number;
  requestId: string;
};

function revealCommentControl(group: HTMLElement, focused = group) {
  const headerBottom = Math.max(
    0,
    document.querySelector("header")?.getBoundingClientRect().bottom ?? 0,
  );
  const menu = document.querySelector('[aria-label="하단 빠른 이동"]')?.getBoundingClientRect();
  const bottom = menu?.height ? Math.min(window.innerHeight, menu.top) : window.innerHeight;
  const target =
    group.getBoundingClientRect().height <= bottom - headerBottom - 24 ? group : focused;
  const rect = target.getBoundingClientRect();
  if (!rect.height || (rect.top >= headerBottom + 12 && rect.bottom <= bottom - 12)) return;
  target.style.scrollMarginTop = `max(6rem, ${headerBottom + 12}px)`;
  target.style.scrollMarginBottom = `max(6rem, ${Math.max(0, window.innerHeight - bottom) + 12}px)`;
  target.scrollIntoView?.({ block: "nearest" });
}

export function IntentCommentEditor({
  owner,
  postId,
  edit,
  parent,
  current,
  targetAvailable,
  suspended,
  checkingAccess,
  peerPending,
  register,
  onPendingChange,
  onAccessDenied,
  focusReadAction,
  loadLatest,
  saved,
  cancel,
  leaveForList,
}: {
  owner: string;
  postId: string;
  edit?: IntentComment;
  parent?: string;
  current?: IntentComment;
  targetAvailable: boolean;
  suspended: boolean;
  checkingAccess: boolean;
  peerPending: boolean;
  register: (control: IntentCommentControl | null) => void;
  onPendingChange: (work: IntentCommentWork) => void;
  onAccessDenied: () => void;
  focusReadAction: () => void;
  loadLatest: () => Promise<IntentComment | null>;
  saved: () => void;
  cancel: () => void;
  leaveForList: () => void;
}) {
  // The keyed editor owns its original target and CAS baseline. A list refresh
  // cannot attach a newer revision to the user's older text.
  const [baseline, setBaseline] = useState(() => ({
    body: edit?.body ?? "",
    revision: edit?.revision ?? 0,
    parentId: edit?.parentId ?? parent ?? null,
  }));
  const [body, setBody] = useState(baseline.body);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<Attempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const active = useRef(true);
  const lock = useRef(false);
  const previousAttempt = useRef<Attempt | null>(null);
  const wasBlocked = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const noticeGroup = useRef<HTMLDivElement>(null);
  const selection = useRef<{
    start: number;
    end: number;
    direction: "forward" | "backward" | "none";
  } | null>(null);
  const restore = useRef(false);
  const state = useRef({ busy, suspended, peerPending, uncertain });
  state.current = { busy, suspended, peerPending, uncertain };
  const changed = body !== baseline.body;
  const blocked = busy || suspended || peerPending;
  const stale = conflicted || (!!edit && !!current && current.revision > baseline.revision);
  const unavailable = !targetAvailable;

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const focus = useCallback(
    (readDraft = false) => {
      if (state.current.suspended) {
        focusReadAction();
        return;
      }
      if (state.current.uncertain && !readDraft) {
        const retry = retryButton.current;
        if (retry?.isConnected && !retry.disabled && !retry.closest("[hidden]")) {
          retry.focus({ preventScroll: true });
          revealCommentControl(noticeGroup.current ?? retry, retry);
        }
        return;
      }
      const node = input.current;
      if (!node?.isConnected || node.disabled || node.closest("[hidden]")) {
        return;
      }
      node.focus({ preventScroll: true });
      const caret = selection.current;
      if (caret) node.setSelectionRange(caret.start, caret.end, caret.direction);
      revealCommentControl(node);
    },
    [focusReadAction],
  );
  const leave = useIntentCommentLeave(
    uncertain,
    checkingAccess,
    () => lock.current || state.current.busy || state.current.peerPending,
  );
  const { clear, confirmDiscard } = useUnsavedChanges(body, {
    dirty: changed || !!uncertain,
    pending: busy || peerPending || !!uncertain,
    clearOnDiscard: false,
    onBlocked: focus,
    blockPendingNavigation: leave.blockNavigation,
  });
  const confirmTransition = useCallback(() => {
    const latest = state.current;
    if (lock.current || latest.busy || latest.suspended || latest.peerPending) return false;
    if (latest.uncertain) {
      focus();
      return false;
    }
    const allowed = confirmDiscard();
    if (!allowed) focus();
    return allowed;
  }, [confirmDiscard, focus]);
  useLayoutEffect(() => {
    register({ confirmTransition, focus });
    return () => register(null);
  }, [register, confirmTransition, focus]);
  useLayoutEffect(() => {
    onPendingChange(busy ? "sending" : uncertain ? "unknown" : "idle");
    return () => onPendingChange("idle");
  }, [busy, uncertain, onPendingChange]);
  useLayoutEffect(() => {
    if (blocked && !wasBlocked.current) restore.current = true;
    wasBlocked.current = blocked;
    if (!restore.current || blocked) return;
    restore.current = false;
    if (
      document.activeElement === document.body ||
      (uncertain && document.activeElement === input.current)
    )
      focus();
  }, [blocked, uncertain, focus]);

  const begin = () => {
    if (lock.current || leave.open || state.current.suspended || state.current.peerPending)
      return false;
    lock.current = true;
    restore.current = true;
    setBusy(true);
    setError(null);
    setMessage(null);
    return true;
  };
  const finish = () => {
    lock.current = false;
    if (active.current) setBusy(false);
  };
  const denied = (cause: unknown) => {
    const kind = classifyIntentCommentFailure(cause);
    if (kind === "authentication" || kind === "forbidden" || kind === "unavailable") {
      setBody("");
      setUncertain(null);
      setConflicted(false);
      onAccessDenied();
      return true;
    }
    return false;
  };
  const submit = async (retry?: Attempt) => {
    if ((!retry && (unavailable || stale || uncertain || !body.trim())) || !begin()) return;
    let attempt = retry ?? null;
    try {
      if (!attempt) {
        const payload = {
          postId,
          id: edit?.id ?? null,
          parentId: baseline.parentId,
          body: body.trim(),
          delete: false as const,
          revision: baseline.revision,
        };
        const previous = previousAttempt.current;
        const requestId =
          previous &&
          JSON.stringify({ ...previous, requestId: undefined }) === JSON.stringify(payload)
            ? previous.requestId
            : await supportRequestId(`${owner}:intent-comment`, payload);
        attempt = { ...payload, requestId };
      }
      previousAttempt.current = attempt;
      if (!active.current) return;
      await intentCommentFn({ data: attempt });
      if (!active.current) return;
      clearSupportRequest(`${owner}:intent-comment`);
      previousAttempt.current = null;
      setUncertain(null);
      setBody("");
      setBaseline({ body: "", revision: 0, parentId: null });
      clear("");
      setMessage("저장했습니다.");
      saved();
    } catch (cause) {
      if (!active.current) return;
      if (denied(cause)) return;
      const kind = classifyIntentCommentFailure(cause);
      // Only an exact server refusal establishes failure. A lost/malformed
      // response keeps the immutable request for its existing idempotent replay.
      setUncertain(kind === "unknown" ? attempt : null);
      setConflicted(kind === "conflict" || kind === "request-conflict");
      setError(kind === "unknown" && attempt ? null : safeIntentCommentError(cause));
    } finally {
      finish();
    }
  };
  const refresh = async () => {
    if (!edit || uncertain || !confirmTransition() || !begin()) return;
    try {
      const latest = await loadLatest();
      if (!active.current) return;
      if (!latest) {
        setError("현재 목록에서 댓글을 찾지 못했어요. 다시 불러와 주세요.");
        return;
      }
      if (!latest.canEdit) {
        setBody("");
        setUncertain(null);
        onAccessDenied();
        return;
      }
      setBaseline({ body: latest.body, revision: latest.revision, parentId: latest.parentId });
      previousAttempt.current = null;
      setBody(latest.body);
      setConflicted(false);
      clear(latest.body);
      setMessage("최신 내용을 불러왔어요.");
    } catch (cause) {
      if (active.current && !denied(cause))
        setError("최신 내용을 불러오지 못했어요. 다시 불러와 주세요.");
    } finally {
      finish();
    }
  };

  return (
    <form
      className="space-y-3"
      hidden={suspended}
      inert={suspended || undefined}
      aria-label={edit ? "댓글 수정" : parent ? "답글 작성" : "댓글 작성"}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <SupportFeedback error={error} message={message} />
      {stale && <p role="status">다른 변경이 있어요. 입력 내용은 유지했어요.</p>}
      {unavailable && <p role="status">이 댓글에는 지금 작성할 수 없어요.</p>}
      <label className="block space-y-1">
        <span>{edit ? "댓글 수정" : parent ? "답글" : "댓글"}</span>
        <textarea
          ref={input}
          required
          rows={3}
          autoFocus={!!edit || !!parent}
          maxLength={2000}
          className={supportInput}
          value={body}
          disabled={blocked || unavailable}
          readOnly={!!uncertain}
          onChange={(event) => {
            if (!uncertain) setBody(event.target.value);
          }}
          onBlur={(event) => {
            const node = event.currentTarget;
            selection.current = {
              start: node.selectionStart,
              end: node.selectionEnd,
              direction: node.selectionDirection,
            };
          }}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={blocked || !!uncertain || unavailable || stale || !body.trim()}
          type="submit"
        >
          {edit ? "수정 저장" : parent ? "답글 저장" : "댓글 저장"}
        </Button>
        {edit && (
          <Button
            type="button"
            variant="outline"
            disabled={blocked || !!uncertain}
            onClick={() => void refresh()}
          >
            최신 내용 불러오기
          </Button>
        )}
        {(edit || parent) && (
          <Button
            type="button"
            variant="outline"
            disabled={blocked || !!uncertain}
            onClick={() => {
              if (confirmTransition()) cancel();
            }}
          >
            취소
          </Button>
        )}
      </div>
      {uncertain && (
        <div ref={noticeGroup} className="space-y-2">
          <p role="status">저장 여부를 확인하지 못했어요. 댓글이 이미 등록됐을 수 있어요.</p>
          <div className="flex flex-wrap gap-2">
            <Button
              ref={retryButton}
              type="button"
              variant="outline"
              disabled={blocked}
              onClick={() => void submit(uncertain)}
            >
              저장 결과 확인
            </Button>
            <Button type="button" variant="outline" disabled={blocked} onClick={leaveForList}>
              초안 버리고 이동
            </Button>
          </div>
          <AlertDialog
            open={leave.open}
            onOpenChange={(open) => {
              if (!open) leave.answer(false);
            }}
          >
            <AlertDialogContent
              className="max-h-[calc(100dvh_-_1rem)] w-[calc(100vw_-_2rem)] overflow-y-auto p-4"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (active.current) focus(true);
              }}
            >
              <AlertDialogTitle>초안을 버리고 이동할까요?</AlertDialogTitle>
              <AlertDialogDescription>
                댓글은 이미 등록됐을 수 있어요. 이동해도 등록된 댓글은 삭제되지 않아요.
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel>계속 머무르기</AlertDialogCancel>
                <AlertDialogAction onClick={() => leave.answer(true)}>
                  초안 버리고 이동
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
    </form>
  );
}
