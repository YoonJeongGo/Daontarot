import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useQuestionsLoad } from "@/lib/use-questions-load";
import { refreshCommunity } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/questions.functions";
import { type QuestionDetail, type QuestionReport } from "@/lib/questions";
import { Button } from "./ui/button";
import {
  SupportLoadState,
  SupportFeedback,
  SupportPager,
  SupportSignIn,
  supportInput,
  supportPanel,
} from "./support-ui";
import { QuestionFrame } from "./question-frame";

export function QuestionAdminPage() {
  const access = useAdminAccess();
  return (
    <QuestionFrame title="질문 신고 관리">
      {access.loading ? (
        <p role="status">권한 확인 중</p>
      ) : !access.signedIn ? (
        <SupportSignIn redirectTo="/admin/questions" />
      ) : !access.isAdmin || !access.sessionVerified ? (
        <p role="alert">관리자 권한이 필요해요.</p>
      ) : (
        <QuestionReports key={access.userId} ownerId={access.userId!} />
      )}
    </QuestionFrame>
  );
}
function QuestionReports({ ownerId }: { ownerId: string }) {
  const [page, setPage] = useState(1);
  const list = useServerFn(api.listQuestionReportsFn);
  const state = useQuestionsLoad(`qna-reports:${ownerId}:${page}`, true, () =>
    list({ data: { page } }),
  );
  return (
    <>
      <SupportLoadState {...state} />
      {state.data && (
        <>
          {state.data.items.map((r) => (
            <QuestionReportRow key={r.id} row={r} ownerId={ownerId} reload={state.reload} />
          ))}
          {state.data.total === 0 && <p>접수된 신고가 없어요.</p>}
          <SupportPager {...state.data} onPage={setPage} />
        </>
      )}
    </>
  );
}
function QuestionReportRow({
  row,
  ownerId,
  reload,
}: {
  row: QuestionReport;
  ownerId: string;
  reload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState<QuestionDetail | null>(null);
  const mutation = useSupportMutation(ownerId);
  const inspect = useServerFn(api.inspectQuestionFn);
  const moderate = useServerFn(api.moderateQuestionFn);
  return (
    <section className={supportPanel}>
      <p>
        {row.answerId ? "답변 신고" : "질문 신고"} ·{" "}
        {row.visibility === "private" ? "비공개" : "공개"} ·{" "}
        {row.status === "open" ? "접수" : "처리됨"} {row.hidden ? "· 숨김" : ""}
      </p>
      <p className="whitespace-pre-wrap break-words">{row.reason}</p>
      <label className="block">
        처리·열람 사유
        <textarea
          className={supportInput}
          minLength={5}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <SupportFeedback {...mutation} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={mutation.pending || reason.trim().length < 5}
          onClick={() =>
            void mutation.run(
              "qna-inspect",
              { questionId: row.questionId, reason },
              () => inspect({ data: { questionId: row.questionId, reason } }),
              setDetail,
            )
          }
        >
          내용 확인
        </Button>
        <Button
          disabled={mutation.pending || reason.trim().length < 5 || row.deleted}
          onClick={() => {
            const payload = {
              reportId: row.id,
              hidden: !row.hidden,
              reason,
              revision: row.revision,
            };
            void mutation.run(
              "qna-moderate",
              payload,
              (requestId) => moderate({ data: { ...payload, requestId } }),
              () => {
                setDetail(null);
                refreshCommunity(reload);
              },
            );
          }}
        >
          {row.hidden ? "복원" : "숨김"}
        </Button>
      </div>
      {detail && (
        <div className="space-y-3 rounded-lg border p-3">
          <p className="font-medium">신고 당시 내용</p>
          <p className="whitespace-pre-wrap break-words">
            {detail.reportedItems?.find((item) => item.id === row.id)?.text}
          </p>
          <p className="font-medium">현재 내용</p>
          <h3 className="font-semibold break-words">{detail.question.title}</h3>
          <p className="whitespace-pre-wrap break-words">{detail.question.body}</p>
          {detail.answers.map((a) => (
            <p key={a.id} className="whitespace-pre-wrap break-words">
              {a.counselorName}: {a.choice === null ? "" : detail.question.options[a.choice]}{" "}
              {a.body} {a.hidden ? "(숨김)" : ""}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
