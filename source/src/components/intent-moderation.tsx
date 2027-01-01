import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { refreshCommunity } from "@/lib/use-community-load";
import * as api from "@/lib/intents.functions";
import { intentTitle, intentReportReasons, type IntentReport } from "@/lib/intents";
import { Button } from "./ui/button";
import { PredictionOpinionModeration } from "./prediction-opinions";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "./ui/alert-dialog";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { IntentFrame } from "./intent-ui";

export function IntentModerationPage() {
  const { user, loading } = useAuth();
  const access = useAdminAccess();
  return (
    <IntentFrame title="전망·소원 관리">
      <Link className="underline" to="/admin">
        관리자 홈
      </Link>
      {loading || access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : user && access.isAdmin ? (
        <>
          <Moderation key={user.id} owner={user.id} />
          <PredictionOpinionModeration key={`opinions:${user.id}`} owner={user.id} />
        </>
      ) : (
        <p>관리자만 이용할 수 있어요.</p>
      )}
    </IntentFrame>
  );
}
function Moderation({ owner }: { owner: string }) {
  const [page, setPage] = useState(1);
  const state = useForumLoad(`intent-reports:${owner}:${page}`, true, () =>
    api.intentReportsFn({ data: { page } }),
  );
  return (
    <>
      <SupportLoadState {...state} />
      {state.data?.items.length === 0 && <p>접수된 신고가 없어요.</p>}
      {state.data?.items.map((r) => (
        <ModerationRow
          key={`${r.id}:${r.revision}:${r.targetRevision}`}
          owner={owner}
          report={r}
          reload={state.reload}
        />
      ))}
      {state.data && <SupportPager {...state.data} onPage={setPage} />}
    </>
  );
}
function ModerationRow({
  owner,
  report: r,
  reload,
}: {
  owner: string;
  report: IntentReport;
  reload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const mutation = useSupportMutation(owner);
  const dirty = useUnsavedChanges(reason);
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        setConfirming(true);
      }}
    >
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogTitle>{r.hidden ? "숨김 해제" : "내용 숨기기"}</AlertDialogTitle>
          <AlertDialogDescription>
            {r.hidden
              ? "작성자의 게시 상태와 공개 범위에 따라 다시 표시돼요."
              : "목록과 참여 화면에서 숨겨져요. 게시 이력과 신고는 보관돼요."}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const input = {
                  id: r.id,
                  hidden: !r.hidden,
                  reason,
                  revision: r.revision,
                  targetRevision: r.targetRevision,
                };
                void mutation.run(
                  "intent-moderate",
                  input,
                  (requestId) => api.intentModerateFn({ data: { ...input, requestId } }),
                  () => {
                    dirty.clear();
                    refreshCommunity(reload);
                  },
                );
              }}
            >
              {r.hidden ? "숨김 해제" : "숨기기"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <h2 className="font-semibold">
        {intentTitle(r.kind)} · {r.targetKind === "post" ? "글" : "댓글"} 신고
      </h2>
      <p>
        {intentReportReasons[r.reason] ?? "기타"} · {r.status === "open" ? "검토 대기" : "검토됨"} ·{" "}
        {r.hidden ? "숨김" : "표시 중"}
      </p>
      <blockquote className="whitespace-pre-wrap break-words">{r.reportedText}</blockquote>
      <p className="whitespace-pre-wrap break-words">{r.detail}</p>
      {r.resolution && <p>이전 처리: {r.resolution}</p>}
      <SupportFeedback {...mutation} />
      <label className="block space-y-1">
        <span>처리 사유</span>
        <textarea
          required
          minLength={5}
          maxLength={500}
          className={supportInput}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <Button disabled={mutation.pending || reason.trim().length < 5}>
        {r.hidden ? "숨김 해제" : "숨기기"}
      </Button>
    </form>
  );
}
