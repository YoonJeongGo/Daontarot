import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { announceCommunityChange } from "@/lib/use-community-load";
import {
  opinionChoices,
  opinionDate,
  type OpinionAdminRow,
  type OpinionChoice,
  type PredictionOpinions as OpinionData,
} from "@/lib/prediction-opinions";
import * as api from "@/lib/prediction-opinions.functions";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./ui/alert-dialog";

export function PredictionOpinions({
  owner,
  postId,
  loginReturn,
  suspended = false,
}: {
  owner: string | null;
  postId: string;
  loginReturn?: string;
  suspended?: boolean;
}) {
  const state = useForumLoad(`opinions:${owner ?? "public"}:${postId}`, true, () =>
    owner ? api.opinionGetFn({ data: { postId } }) : api.opinionPublicGetFn({ data: { postId } }),
  );
  const data = state.data;
  useEffect(() => {
    if (!data || data.phase === "closed") return;
    const next = data.phase === "pending" ? data.opensAt : data.closesAt;
    const remaining = new Date(next).getTime() - new Date(data.serverNow).getTime();
    if (!Number.isFinite(remaining) || remaining < 0) return;
    const timer = window.setTimeout(state.reload, Math.min(remaining + 50, 2147483647));
    return () => window.clearTimeout(timer);
  }, [data, state.reload]);
  return (
    <section className={supportPanel} aria-label="이용자 의견">
      <h2 className="text-xl font-bold">이용자 의견</h2>
      <p className="text-sm text-muted-foreground">
        참여자의 생각이며 사실 확인이나 적중률을 뜻하지 않아요.
      </p>
      <SupportLoadState {...state} />
      {data && (
        <>
          <p>
            {data.phase === "pending"
              ? "대상 날짜가 끝나면 의견을 남길 수 있어요."
              : data.phase === "closed"
                ? "의견 기간이 끝났어요."
                : "의견을 남겨 주세요."}
          </p>
          <p className="text-sm text-muted-foreground">
            한국 시간 {opinionDate(data.opensAt)} ~ {opinionDate(data.closesAt)} · 마감 후 수정·취소
            불가
          </p>
          <h3 className="font-semibold">이용자 {data.total}명</h3>
          {data.total === 0 && <p>아직 이용자 의견이 없어요.</p>}
          <ul className="space-y-1">
            {(Object.entries(opinionChoices) as [OpinionChoice, string][]).map(([key, label]) => (
              <li key={key}>
                {label} <span>{data.counts[key]}명</span>
              </li>
            ))}
          </ul>
          <p>글쓴이 의견: {data.authorChoice ? opinionChoices[data.authorChoice] : "없음"}</p>
          <p className="text-sm text-muted-foreground">
            글쓴이 의견과 숨긴 의견은 이용자 수에 포함하지 않아요.
          </p>
          {!owner ? (
            <Link
              to="/login"
              search={{
                redirectTo: loginReturn ?? `/predictions?postId=${encodeURIComponent(postId)}`,
              }}
              className="underline"
            >
              로그인하고 의견 남기기
            </Link>
          ) : (
            <OpinionEditor
              key={`${owner}:${postId}`}
              owner={owner}
              data={data}
              loading={state.loading || suspended}
              reload={state.reload}
            />
          )}
        </>
      )}
    </section>
  );
}
function OpinionEditor({
  owner,
  data,
  loading,
  reload,
}: {
  owner: string;
  data: OpinionData;
  loading: boolean;
  reload: () => void;
}) {
  const [choice, setChoice] = useState<OpinionChoice | "">(
    data.own && !data.own.cancelled ? data.own.choice : "",
  );
  const [revision, setRevision] = useState(data.own?.revision ?? 0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const mutation = useSupportMutation(owner);
  const changed = revision !== (data.own?.revision ?? 0);
  const reset = () => {
    setRevision(data.own?.revision ?? 0);
    setChoice(data.own && !data.own.cancelled ? data.own.choice : "");
  };
  const submit = (cancel: boolean) => {
    if (loading || mutation.pending || changed || !(cancel ? data.canCancel : data.canWrite))
      return;
    const input = {
      postId: data.postId,
      choice: cancel ? null : (choice as OpinionChoice),
      cancel,
      optionsVersion: data.optionsVersion,
      revision,
    };
    void mutation.run(
      "prediction-opinion",
      input,
      (requestId) => api.opinionSaveFn({ data: { ...input, requestId } }),
      (result) => {
        setRevision(result.revision);
        if (cancel) setChoice("");
        announceCommunityChange();
        reload();
      },
    );
  };
  return (
    <form
      className="space-y-3 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit(false);
      }}
    >
      <SupportFeedback {...mutation} />
      {data.own && (
        <p>
          내 의견: {data.own.cancelled ? "취소됨" : opinionChoices[data.own.choice]}
          {data.own.hidden ? " · 숨김" : ""}
          {data.own.authorSelf ? " · 글쓴이 의견" : ""}
        </p>
      )}
      {data.own?.hidden && <p>관리자가 숨긴 의견은 집계에 포함되지 않아요.</p>}
      {changed && (
        <div role="status">
          <p>다른 변경이 있어요. 최신 의견을 확인해 주세요.</p>
          <Button type="button" variant="outline" onClick={reset}>
            최신 의견 불러오기
          </Button>
        </div>
      )}
      <fieldset
        disabled={!data.canWrite || loading || mutation.pending || changed}
        className="space-y-2"
      >
        <legend className="font-semibold">내 의견 선택</legend>
        {(Object.entries(opinionChoices) as [OpinionChoice, string][]).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              name={`opinion-${data.postId}`}
              value={value}
              checked={choice === value}
              onChange={() => setChoice(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!choice || !data.canWrite || loading || mutation.pending || changed}>
          {data.own && !data.own.cancelled ? "의견 수정" : "의견 저장"}
        </Button>
        {data.own && !data.own.cancelled && (
          <Button
            type="button"
            variant="outline"
            disabled={!data.canCancel || loading || mutation.pending || changed}
            onClick={() => setConfirmCancel(true)}
          >
            의견 취소
          </Button>
        )}
      </div>
      <AlertDialog open={confirmCancel && !loading} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogTitle>의견 취소</AlertDialogTitle>
          <AlertDialogDescription>내 의견을 집계에서 제외할까요?</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>돌아가기</AlertDialogCancel>
            <AlertDialogAction
              disabled={!data.canCancel || mutation.pending || changed}
              onClick={() => submit(true)}
            >
              취소하기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

export function PredictionOpinionModeration({ owner }: { owner: string }) {
  const [page, setPage] = useState(1);
  const state = useForumLoad(`opinion-admin:${owner}:${page}`, true, () =>
    api.opinionAdminListFn({ data: { page } }),
  );
  return (
    <section className="space-y-4" aria-label="전망 의견 관리">
      <h2 className="text-xl font-bold">전망 의견 관리</h2>
      <SupportLoadState {...state} />
      {state.data?.items.length === 0 && <p>등록된 의견이 없어요.</p>}
      {state.data?.items.map((row) => (
        <OpinionModerationRow
          key={`${owner}:${row.id}:${row.revision}`}
          owner={owner}
          row={row}
          reload={state.reload}
        />
      ))}
      {state.data && <SupportPager {...state.data} onPage={setPage} />}
    </section>
  );
}
function OpinionModerationRow({
  owner,
  row,
  reload,
}: {
  owner: string;
  row: OpinionAdminRow;
  reload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const audit = useForumLoad(`opinion-audit:${owner}:${row.id}:${row.revision}`, showAudit, () =>
    api.opinionAuditFn({ data: { id: row.id } }),
  );
  const mutation = useSupportMutation(owner);
  const actionLabel = row.hidden ? "의견 숨김 해제" : "의견 숨기기";
  const actionNames = {
    create: "등록",
    edit: "수정",
    cancel: "취소",
    restore: "다시 등록",
    moderate_hide: "관리자 숨김",
    moderate_restore: "관리자 숨김 해제",
  };
  return (
    <form
      className={supportPanel}
      onSubmit={(event) => {
        event.preventDefault();
        setConfirmed(true);
      }}
    >
      <h3 className="font-semibold">{row.postTitle}</h3>
      <p>
        {row.authorSelf ? "글쓴이 의견" : "이용자 의견"}: {opinionChoices[row.choice]} ·{" "}
        {row.cancelled ? "취소됨" : row.hidden ? "숨김" : "표시 중"}
      </p>
      {!row.postVisible && <p>원문이 공개 중이 아니어서 집계가 표시되지 않아요.</p>}
      {row.lastReason && <p>이전 처리: {row.lastReason}</p>}
      <SupportFeedback {...mutation} />
      <label className="block space-y-1">
        <span>의견 처리 사유</span>
        <textarea
          className={supportInput}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          required
          minLength={5}
          maxLength={500}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={mutation.pending || reason.trim().length < 5}>{actionLabel}</Button>
        <Button type="button" variant="outline" onClick={() => setShowAudit(!showAudit)}>
          {showAudit ? "이력 닫기" : "처리 이력"}
        </Button>
      </div>
      {showAudit && (
        <div>
          <SupportLoadState {...audit} />
          <ol>
            {audit.data?.items.map((item, index) => (
              <li key={index}>
                {opinionDate(item.createdAt)} · {actionNames[item.action]}
                {item.nextChoice ? ` · ${opinionChoices[item.nextChoice]}` : ""}
                {item.reason ? ` · ${item.reason}` : ""}
              </li>
            ))}
          </ol>
        </div>
      )}
      <AlertDialog open={confirmed} onOpenChange={setConfirmed}>
        <AlertDialogContent>
          <AlertDialogTitle>{actionLabel}</AlertDialogTitle>
          <AlertDialogDescription>
            {row.hidden
              ? "작성자 취소와 원문의 공개 상태에 따라 집계에 다시 포함돼요."
              : "의견 내용은 보관하고 공개 집계에서 제외해요."}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>돌아가기</AlertDialogCancel>
            <AlertDialogAction
              disabled={mutation.pending}
              onClick={() => {
                const input = { id: row.id, hidden: !row.hidden, reason, revision: row.revision };
                void mutation.run(
                  "opinion-moderate",
                  input,
                  (requestId) => api.opinionModerateFn({ data: { ...input, requestId } }),
                  () => {
                    announceCommunityChange();
                    reload();
                  },
                );
              }}
            >
              {actionLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
