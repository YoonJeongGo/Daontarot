import { useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import {
  getInquiryReportFn,
  listInquiryReportsFn,
  reviewInquiryReportFn,
} from "@/lib/inquiry-chat.functions";
import type { InquiryReportDetail } from "@/lib/inquiry-chat";
import { InquiryShell } from "./inquiry-chat";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";
import { Button } from "./ui/button";
export function InquiryModeration() {
  return (
    <InquiryShell title="일반 문의 신고 관리" returnTo="/admin/inquiry-reports">
      {(actorId) => <ModerationSession key={actorId} actorId={actorId} />}
    </InquiryShell>
  );
}
function ModerationSession({ actorId }: { actorId: string }) {
  const [status, setStatus] = useState<"all" | "open" | "reviewed" | "dismissed">("open");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useServerFn(listInquiryReportsFn);
  const result = useCommunityLoad(`inquiry-reports:${actorId}:${status}:${page}`, true, () =>
    list({ data: { status, page } }),
  );
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        관리자는 신고된 메시지만 검토할 수 있습니다. 모든 개인 대화방을 열람하는 권한이 아니며,
        신고만으로 자동 삭제·제한하지 않습니다.
      </p>
      <label className="block space-y-2 text-sm">
        신고 상태
        <select
          className={catalogFieldClass}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status);
            setPage(1);
            setSelected(null);
          }}
        >
          <option value="open">검토 대기</option>
          <option value="reviewed">검토 완료</option>
          <option value="dismissed">반려</option>
          <option value="all">전체</option>
        </select>
      </label>
      {result.loading ? (
        <p role="status">관리 권한과 신고 조회 중</p>
      ) : result.error ? (
        <CatalogFailure
          message="신고를 불러오지 못했습니다. 관리자 계정과 권한을 확인해주세요."
          retry={result.reload}
        />
      ) : (
        result.data?.actorId === actorId && (
          <>
            <div className="space-y-3">
              {!result.data.items.length ? (
                <p>조건에 맞는 신고가 없습니다.</p>
              ) : (
                result.data.items.map((report) => (
                  <article key={report.id} className="space-y-2 rounded-xl border p-4">
                    <p className="text-sm">
                      {report.reason} · {report.status} ·{" "}
                      {new Date(report.createdAt).toLocaleString("ko-KR")}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {report.detail || "추가 설명 없음"}
                    </p>
                    <Button
                      variant="outline"
                      data-testid="inquiry-report-open"
                      onClick={() => setSelected(report.id)}
                    >
                      신고 상세 검토
                    </Button>
                  </article>
                ))
              )}
            </div>
            <nav className="flex flex-wrap gap-3">
              <Button variant="outline" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>
                이전
              </Button>
              <span>
                {page} / {Math.max(1, Math.ceil(result.data.total / result.data.size))}
              </span>
              <Button
                variant="outline"
                disabled={page * result.data.size >= result.data.total}
                onClick={() => setPage((n) => n + 1)}
              >
                다음
              </Button>
              <Button variant="outline" onClick={result.reload}>
                신고 새로고침
              </Button>
            </nav>
          </>
        )
      )}
      {selected && (
        <ReportReview
          key={`${actorId}:${selected}`}
          actorId={actorId}
          reportId={selected}
          onChange={result.reload}
        />
      )}
    </div>
  );
}
function ReportReview({
  actorId,
  reportId,
  onChange,
}: {
  actorId: string;
  reportId: string;
  onChange: () => void;
}) {
  const get = useServerFn(getInquiryReportFn);
  const result = useCommunityLoad(
    `inquiry-report:${actorId}:${reportId}`,
    true,
    () => get({ data: { reportId } }),
    false,
  );
  if (result.loading) return <p role="status">신고 메시지 조회 중</p>;
  if (result.error || result.data?.actorId !== actorId)
    return <CatalogFailure message="신고 상세를 불러오지 못했습니다." retry={result.reload} />;
  return (
    <ReviewEditor
      key={`${reportId}:${result.data.revision}:${result.data.restrictionRevision}`}
      initial={result.data}
      reload={() => {
        result.reload();
        onChange();
      }}
    />
  );
}
export function ReviewEditor({
  initial,
  reload,
}: {
  initial: InquiryReportDetail;
  reload: () => void;
}) {
  const [status, setStatus] = useState(initial.status);
  const [restrict, setRestrict] = useState(initial.adminRestricted);
  const [reason, setReason] = useState("");
  const mutation = useSupportMutation(initial.actorId);
  const review = useServerFn(reviewInquiryReportFn);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutation.run(
      `inquiry-review:${initial.id}`,
      {
        status,
        restrict,
        reason,
        revision: initial.revision,
        restrictionRevision: initial.restrictionRevision,
      },
      async () => {
        const result = await review({
          data: {
            reportId: initial.id,
            status,
            revision: initial.revision,
            restrictSender: restrict,
            restrictionRevision: initial.restrictionRevision,
            reason,
          },
        });
        if (result.actorId !== initial.actorId) throw new Error("계정이 변경되었습니다.");
        return result;
      },
      reload,
    );
  };
  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border border-gold/20 p-5">
      <h2 className="text-lg font-medium">신고 상세와 처리</h2>
      <blockquote
        data-testid="inquiry-reported-message"
        className="whitespace-pre-wrap break-words rounded-lg border p-4 text-sm"
      >
        {initial.message}
      </blockquote>
      <p className="text-sm">신고 내용: {initial.detail || "추가 설명 없음"}</p>
      <label className="block space-y-2 text-sm">
        처리 상태
        <select
          className={catalogFieldClass}
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="open">검토 대기</option>
          <option value="reviewed">검토 완료</option>
          <option value="dismissed">반려</option>
        </select>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={restrict} onChange={(e) => setRestrict(e.target.checked)} />
        신고된 발신자의 이 문의방 메시지 전송 제한
      </label>
      <p className="text-xs text-muted-foreground">
        체크를 해제해도 상대 참여자가 설정한 제한은 유지됩니다. 대화 열람과 예약 권리, 고객지원
        접근은 제한하지 않습니다.
      </p>
      <label className="block space-y-2 text-sm">
        검토·제한·해제 근거
        <textarea
          data-testid="inquiry-review-reason"
          className={catalogFieldClass}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {mutation.error && <CatalogFailure message={mutation.error} />}
      <div className="flex gap-3">
        <Button
          type="submit"
          variant="gold"
          data-testid="inquiry-review-save"
          disabled={mutation.pending || !reason.trim()}
        >
          검토 결과 저장
        </Button>
        <Button type="button" variant="outline" onClick={reload}>
          최신 신고 다시 불러오기
        </Button>
      </div>
    </form>
  );
}
