import { useState } from "react";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/question-recruitment.functions";
import * as old from "@/lib/question-workflows.functions";
import { safeQwrReadError, type QwrPublic, type QwrResult } from "@/lib/question-recruitment";
import { Button } from "./ui/button";
import {
  SupportFeedback,
  SupportLoadState,
  SupportPager,
  supportInput,
  supportPanel,
} from "./support-ui";
import { AdminBox } from "./question-workflows-view";
import { QuestionRequestFrame } from "./question-request-frame";
import { requestDate } from "@/lib/community-dates";
import { PublicRequest } from "./question-request-detail";

export function AdminQuestionRequestHub() {
  const a = useAdminAccess();
  return (
    <QuestionRequestFrame admin>
      {a.loading ? (
        <p role="status">계정 확인 중</p>
      ) : a.isAdmin && a.userId ? (
        <>
          <RecruitmentAdmin key={a.userId} owner={a.userId} />
          <h2 className="text-xl font-bold">지정 의뢰 · 이용권</h2>
          <AdminBox key={"private-" + a.userId} owner={a.userId} />
        </>
      ) : (
        <p role="alert">접근 권한이 없어요.</p>
      )}
    </QuestionRequestFrame>
  );
}
export function RecruitmentAdmin({ owner }: { owner: string }) {
  const [page, setPage] = useState(1),
    [name, setName] = useState(""),
    [minutes, setMinutes] = useState(""),
    [count, setCount] = useState(""),
    [reason, setReason] = useState(""),
    [selected, setSelected] = useState(""),
    [inspection, setInspection] = useState<QwrPublic | null>(null);
  const list = useForumLoad(
      `${owner}:qwr-admin:${page}`,
      true,
      () => api.qwrAdminListFn({ data: { page } }),
      true,
      safeQwrReadError,
    ),
    m = useSupportMutation(owner),
    data = list.data?.actorId === owner ? list.data : null;
  const row = data?.items.find((x) => x.id === selected);
  const reload = () => {
    list.reload();
    setInspection(null);
  };
  return (
    <section className="space-y-4">
      <SupportLoadState {...list} />
      <SupportFeedback {...m} />
      <form
        className={supportPanel}
        data-testid="recruitment-policy"
        onSubmit={(e) => {
          e.preventDefault();
          const payload = {
            title: name,
            deadlineMinutes: Number(minutes),
            targetCount: Number(count),
          };
          void m.run(
            "qwr-policy",
            payload,
            (requestId) => api.qwrPolicyFn({ data: { ...payload, requestId } }),
            () => {
              setName("");
              setMinutes("");
              setCount("");
              list.reload();
              window.dispatchEvent(new Event("daon:community-changed"));
            },
          );
        }}
      >
        <h2 className="font-semibold">공개 모집 시험 정책</h2>
        <p className="text-sm">
          활성 시험 상담사만 참여해요. 첫 답변에 이용권 1장 사용, 0답변 마감·만료만 복원해요. 일부
          답변 후에는 사용 내역이 유지돼요.
        </p>
        <fieldset disabled={m.pending} className="min-w-0 space-y-3">
          <label className="block">
            공개 정책 이름
            <input
              className={supportInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              required
            />
          </label>
          <label className="block">
            모집 목표(명)
            <input
              className={supportInput}
              type="number"
              min={2}
              max={10}
              value={count}
              onChange={(e) => setCount(e.target.value)}
              required
            />
          </label>
          <label className="block">
            모집 기한(분)
            <input
              className={supportInput}
              type="number"
              min={1}
              max={10080}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              required
            />
          </label>
          <Button type="submit">공개 정책 만들기</Button>
        </fieldset>
      </form>
      {data && (
        <section className={supportPanel}>
          <h2 className="font-semibold">공개 의뢰 관리 · {data.total}건</h2>
          <label className="block">
            공개 의뢰
            <select
              className={supportInput}
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setInspection(null);
              }}
            >
              <option value="">선택</option>
              {data.items.map((r, i) => (
                <option key={r.id} value={r.id}>
                  {r.ownerAlias} · {requestDate(r.createdAt)} · 답변 {r.answerCount}/{r.targetCount}{" "}
                  · {r.hidden ? "공개 중단" : r.status === "closed" ? "마감" : "진행"} ·{" "}
                  {(data.page - 1) * data.size + i + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            공개 의뢰 처리 사유
            <textarea
              className={supportInput}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </label>
          <div className="flex flex-wrap gap-2 mt-3">
            <Button
              disabled={m.pending || !row || reason.trim().length < 5}
              onClick={() => {
                const payload = { id: selected, reason };
                void m.run(
                  "qwr-inspect",
                  payload,
                  (requestId) => old.qwfInspectFn({ data: { ...payload, requestId } }),
                  (r) => setInspection((r as unknown as QwrResult).item as QwrPublic),
                );
              }}
            >
              사유 남기고 열람
            </Button>
            {row &&
              (["close", row.hidden ? "unhide" : "hide"] as const).map((action) => (
                <Button
                  key={action}
                  variant="outline"
                  disabled={
                    m.pending ||
                    reason.trim().length < 5 ||
                    (action === "close" && row.status === "closed")
                  }
                  onClick={() => {
                    const payload = {
                      id: row.id,
                      action,
                      expectedRevision: row.revision,
                      counselorId: null,
                      body: "",
                      choice: null,
                      reason,
                    };
                    void m.run(
                      "qwr-admin-action",
                      payload,
                      (requestId) => api.qwrActionFn({ data: { ...payload, requestId } }),
                      reload,
                    );
                  }}
                >
                  {action === "close" ? "관리 마감" : action === "hide" ? "공개 중단" : "공개 재개"}
                </Button>
              ))}
          </div>
          <SupportPager page={data.page} size={data.size} total={data.total} onPage={setPage} />
          {inspection && (
            <PublicRequest
              item={inspection}
              owner={owner}
              enabled={false}
              counselors={[]}
              reload={reload}
            />
          )}
        </section>
      )}
    </section>
  );
}
