import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import * as api from "@/lib/settlement-statements.functions";
import {
  safeStatementReadError,
  statementStateLabels,
  type StatementTotals,
} from "@/lib/settlement-statements";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";
import { StatementMonthly } from "./statement-monthly";

const money = (value: number | undefined) =>
  typeof value === "number" ? value.toLocaleString("ko-KR") + "원" : "미구분";
type MoneyKey = Exclude<
  keyof StatementTotals,
  "bookings" | "refundReviewCount" | "refundEvidenceVersion"
>;
const totalsLabels: [MoneyKey, string][] = [
  ["bookingAmount", "예약 금액"],
  ["reportedAmount", "고객 입금 보고 총액"],
  ["verifiedReceiptAmount", "검증된 총수납"],
  ["testReceiptAmount", "시험 입금 총액"],
  ["refundAmount", "환불 기록"],
  ["completedRefundAmount", "환불 처리 완료"],
  ["pendingRefundAmount", "환불 미완료"],
  ["plannedAmount", "시험 정산 예정"],
];
const legacyLabels: [MoneyKey, string][] = [
  ["bookingAmount", "예약 금액"],
  ["reportedAmount", "이전 보고 계산액"],
  ["verifiedReceiptAmount", "이전 수납 계산액"],
  ["testReceiptAmount", "이전 시험입금 계산액"],
  ["refundAmount", "이전 환불 계산액"],
  ["plannedAmount", "이전 정산 계산액"],
];
const bookingStates: Record<string, string> = {
  pending_payment: "입금 대기",
  confirmed: "예약 확정",
  completed: "상담 완료",
  cancelled: "예약 취소",
};
const auditLabels: Record<string, string> = {
  calculated: "명세 계산",
  reviewed: "검토 완료",
  needs_review: "재검토",
  exported: "내보내기",
};
export function SettlementStatements({
  manage = false,
  period,
  onPeriodChange,
}: {
  manage?: boolean;
  period: string;
  onPeriodChange: (period: string) => void;
}) {
  const auth = useAuth(),
    access = useAdminAccess();
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-5xl space-y-5 px-4 py-6 pb-36">
        <Link to={manage ? "/admin" : "/mypage"} className="underline">
          뒤로
        </Link>
        <h1 className="text-2xl font-semibold">{manage ? "명세 검토" : "상담 명세"}</h1>
        <p className="rounded-xl border border-gold/30 p-3 text-sm">
          시험 명세 · 실제 송금은 처리하지 않습니다.
        </p>
        {auth.loading || (manage && access.loading) ? (
          <p role="status">계정 확인 중</p>
        ) : auth.error ? (
          <CatalogFailure message={auth.error} />
        ) : !auth.user ? (
          <Button asChild>
            <Link
              to="/login"
              search={{
                redirectTo: (manage ? "/admin/settlements" : "/settlements") + "?period=" + period,
              }}
            >
              로그인
            </Link>
          </Button>
        ) : manage && !access.isAdmin ? (
          <p>관리자만 이용할 수 있습니다.</p>
        ) : (
          <StatementSession
            key={auth.user.id + ":" + period + ":" + manage}
            actorId={auth.user.id}
            period={period}
            onPeriodChange={onPeriodChange}
            manage={manage}
          />
        )}
      </main>
      <SiteFooter />
    </>
  );
}
function Totals({ totals }: { totals: StatementTotals }) {
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {(totals.refundEvidenceVersion === 1 ? totalsLabels : legacyLabels).map(([key, label]) => (
        <div key={key} className="rounded-lg border p-3">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="break-words text-lg font-medium" data-testid={"statement-total-" + key}>
            {money(totals[key])}
          </dd>
        </div>
      ))}
    </dl>
  );
}
function StatementSession({
  actorId,
  period,
  onPeriodChange,
  manage,
}: {
  actorId: string;
  period: string;
  onPeriodChange: (value: string) => void;
  manage: boolean;
}) {
  const dashboard = useServerFn(api.statementDashboardFn),
    createPolicy = useServerFn(api.statementPolicyCreateFn),
    calculate = useServerFn(api.statementCalculateFn),
    get = useServerFn(api.statementGetFn),
    review = useServerFn(api.statementReviewFn),
    exportData = useServerFn(api.statementExportFn);
  const mutation = useSupportMutation(actorId);
  const [counselorId, setCounselor] = useState(""),
    [policyId, setPolicy] = useState(""),
    [selectedId, setSelected] = useState("");
  const [name, setName] = useState(""),
    [rate, setRate] = useState(""),
    [policyReason, setPolicyReason] = useState(""),
    [reviewReason, setReviewReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [monthlyRevision, refreshMonthly] = useState(0);
  const policyDraft = useUnsavedChanges(JSON.stringify([name, rate, policyReason]));
  const reviewDraft = useUnsavedChanges(reviewReason);
  const result = useForumLoad(
    "statements:" + actorId + ":" + period,
    true,
    async () => {
      const value = await dashboard({ data: { period } });
      if (value.actorId !== actorId) throw Error("계정이 변경되었습니다.");
      return value;
    },
    true,
    safeStatementReadError,
  );
  const detail = useForumLoad(
    "statement:" + actorId + ":" + selectedId,
    !!selectedId,
    async () => {
      const value = await get({ data: { id: selectedId } });
      if (value.actorId !== actorId) throw Error("계정이 변경되었습니다.");
      return value.statement;
    },
    true,
    safeStatementReadError,
  );
  const data = result.data,
    statement = detail.data;
  const chosenCounselor = counselorId || data?.counselors[0]?.id || "",
    chosenPolicy = policyId || data?.policies[0]?.id || "";
  const check = <T extends { actorId: string }>(value: T): T => {
    if (value.actorId !== actorId) throw Error("계정이 변경되었습니다.");
    return value;
  };
  const moveMonth = (delta: number) => {
    const [year, month] = period.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1 + delta, 1));
    const next = date.toISOString().slice(0, 7);
    if (next >= "2000-01" && next <= "2100-12") onPeriodChange(next);
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Button
          variant="outline"
          onClick={() => moveMonth(-1)}
          disabled={mutation.pending || period === "2000-01"}
        >
          이전 달
        </Button>
        <label className="space-y-1 text-sm">
          조회 월
          <input
            type="month"
            min="2000-01"
            max="2100-12"
            className={catalogFieldClass}
            value={period}
            disabled={mutation.pending}
            onChange={(e) => {
              if (/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(e.target.value))
                onPeriodChange(e.target.value);
            }}
          />
        </label>
        <Button
          variant="outline"
          onClick={() => moveMonth(1)}
          disabled={mutation.pending || period === "2100-12"}
        >
          다음 달
        </Button>
      </div>
      {result.loading && <p role="status">명세 조회 중</p>}
      {result.error && <CatalogFailure message={result.error} retry={result.reload} />}
      {mutation.error && <CatalogFailure message={mutation.error} />}
      {feedback && <p role="status">{feedback}</p>}
      {data && (
        <>
          {manage && data.admin && (
            <details className="rounded-xl border p-4">
              <summary className="cursor-pointer font-medium">시험 규칙 등록</summary>
              <form
                className="mt-4 space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const body = {
                    name,
                    commissionBps: Math.round(Number(rate) * 100),
                    reason: policyReason,
                  };
                  void mutation.run(
                    "statement-policy",
                    body,
                    async (requestId) =>
                      check(await createPolicy({ data: { ...body, requestId } })),
                    (saved) => {
                      policyDraft.clear();
                      setPolicy(saved.policyId);
                      result.reload();
                      setFeedback("시험 규칙을 등록했어요.");
                    },
                  );
                }}
              >
                <fieldset disabled={mutation.pending} className="space-y-3">
                  <label className="block space-y-1">
                    규칙 이름
                    <input
                      required
                      maxLength={80}
                      className={catalogFieldClass}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <label className="block space-y-1">
                    공제율(%)
                    <input
                      required
                      type="number"
                      min={0}
                      max={100}
                      step={0.01}
                      className={catalogFieldClass}
                      value={rate}
                      onChange={(e) => setRate(e.target.value)}
                    />
                    <span className="text-xs text-muted-foreground">
                      계산 결과는 원 미만을 버립니다.
                    </span>
                  </label>
                  <label className="block space-y-1">
                    등록 사유
                    <input
                      required
                      minLength={5}
                      maxLength={500}
                      className={catalogFieldClass}
                      value={policyReason}
                      onChange={(e) => setPolicyReason(e.target.value)}
                    />
                  </label>
                  <Button type="submit">등록</Button>
                </fieldset>
              </form>
            </details>
          )}
          <form
            className="grid grid-cols-1 items-end gap-3 rounded-xl border p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
            onSubmit={(e) => {
              e.preventDefault();
              const body = { counselorId: chosenCounselor, period, policyId: chosenPolicy };
              void mutation.run(
                "statement-calculate",
                body,
                async (requestId) => check(await calculate({ data: { ...body, requestId } })),
                (saved) => {
                  if (saved.statement.id !== selectedId && !reviewDraft.confirmDiscard()) {
                    result.reload();
                    return;
                  }
                  reviewDraft.clear("");
                  setReviewReason("");
                  setSelected(saved.statement.id);
                  detail.reload();
                  result.reload();
                  refreshMonthly((v) => v + 1);
                  setFeedback(
                    saved.reused
                      ? "변경된 내용이 없어 기존 명세를 열었어요."
                      : "명세를 계산했어요.",
                  );
                },
              );
            }}
          >
            <label className="min-w-0 space-y-1">
              상담사
              <select
                className={catalogFieldClass}
                value={chosenCounselor}
                onChange={(e) => setCounselor(e.target.value)}
                disabled={mutation.pending || !data.counselors.length}
              >
                {data.counselors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0 space-y-1">
              시험 규칙
              <select
                className={catalogFieldClass}
                value={chosenPolicy}
                onChange={(e) => setPolicy(e.target.value)}
                disabled={mutation.pending || !data.policies.length}
              >
                {!data.policies.length && <option value="">등록된 규칙 없음</option>}
                {data.policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · v{p.version} · {p.commissionBps / 100}%
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" disabled={mutation.pending || !chosenCounselor || !chosenPolicy}>
              명세 계산
            </Button>
          </form>
          <StatementMonthly
            key={`${actorId}:${chosenCounselor}:${chosenPolicy}:${period}`}
            actorId={actorId}
            counselorId={chosenCounselor}
            policyId={chosenPolicy}
            period={period}
            refresh={monthlyRevision}
            onSelect={(id) => {
              if (!reviewDraft.confirmDiscard()) return;
              reviewDraft.clear("");
              setReviewReason("");
              setSelected(id);
            }}
          />
          <section className="space-y-3" aria-label="기간별 명세">
            <h2 className="text-lg font-semibold">{period} 명세</h2>
            {!data.statements.length ? (
              <p>저장된 명세가 없어요.</p>
            ) : (
              data.statements.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3"
                  data-testid="statement-row"
                  data-statement-id={s.id}
                >
                  <span className="min-w-0 break-words">
                    {s.counselorName} · 규칙 v{s.policyVersion} · {statementStateLabels[s.state]}
                    {s.totals.refundEvidenceVersion !== 1 && " · 이전 계산"}
                  </span>
                  <Button
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => {
                      if (!reviewDraft.confirmDiscard()) return;
                      reviewDraft.clear("");
                      setSelected(s.id);
                      setReviewReason("");
                    }}
                  >
                    명세 보기
                  </Button>
                </div>
              ))
            )}
          </section>
        </>
      )}
      {selectedId && (
        <section className="space-y-4 rounded-xl border p-4" aria-label="명세 상세">
          {detail.loading && <p role="status">상세 조회 중</p>}
          {detail.error && <CatalogFailure message={detail.error} retry={detail.reload} />}
          {statement && (
            <>
              <h2
                className="break-words text-lg font-semibold"
                data-testid="statement-detail-heading"
              >
                {statement.counselorName} · {statement.period}
              </h2>
              <p>
                {statementStateLabels[statement.state]} · 규칙 v{statement.policy.version} ·{" "}
                {statement.policy.commissionBps / 100}% 공제
              </p>
              <p className="break-words text-sm" data-testid="statement-calculation-basis">
                계산{" "}
                {new Date(statement.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}{" "}
                · 계산 v{statement.calculationVersion ?? 1} · 적용 규칙 v
                {statement.policySnapshotVersion ?? "미확인"}
              </p>
              {!statement.freshness?.current && (
                <p
                  role="status"
                  data-testid="statement-stale-warning"
                  className="rounded-lg border p-3 text-sm"
                >
                  원자료나 계산 기준이 바뀌었어요. 다시 계산해 주세요. 이전 검토 기록은 보존됩니다.
                </p>
              )}
              {statement.totals.refundEvidenceVersion === 1 && (
                <p className="text-sm text-muted-foreground">
                  입금액은 환불 전 총액입니다. 고객 보고와 시험 입금은 정산에서 제외합니다. 상담
                  완료 건의 검증된 수납에서 처리 완료된 환불을 제외하고 시험 규칙을 적용합니다.
                  미완료 환불은 정산을 보류합니다. 처리 완료는 예약의 상태·시각 기록이며 실제 송금
                  완료를 뜻하지 않습니다.
                </p>
              )}
              {statement.totals.refundEvidenceVersion !== 1 ? (
                <p className="rounded-lg border p-3 text-sm" data-testid="statement-legacy-warning">
                  이전 계산 명세예요. 환불 기록을 구분하려면 다시 계산해 주세요.
                </p>
              ) : (
                !!statement.totals.refundReviewCount && (
                  <p data-testid="statement-refund-review">
                    환불 확인 필요 {statement.totals.refundReviewCount}건 · 해당 정산 보류
                  </p>
                )
              )}
              <Totals totals={statement.totals} />
              <Button
                variant="outline"
                disabled={mutation.pending}
                onClick={() =>
                  void mutation.run(
                    "statement-export:" + statement.id,
                    { id: statement.id },
                    async (requestId) =>
                      check(await exportData({ data: { id: statement.id, requestId } })),
                    (saved) => {
                      const url = URL.createObjectURL(
                        new Blob([saved.csv], { type: "text/csv;charset=utf-8" }),
                      );
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = saved.filename;
                      a.click();
                      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                      detail.reload();
                      setFeedback("명세 파일을 저장했어요.");
                    },
                  )
                }
              >
                CSV 저장
              </Button>
              <div className="space-y-3">
                {!statement.rows.length ? (
                  <p>이 기간에 예약이 없어요.</p>
                ) : (
                  statement.rows.map((r) => (
                    <article
                      key={r.bookingId}
                      className="space-y-2 rounded-lg border p-3"
                      data-testid="statement-booking-row"
                      data-booking-id={r.bookingId}
                    >
                      <p className="break-words font-medium">
                        {r.customerLabel} · {r.date} {r.time.slice(0, 5)} ·{" "}
                        {bookingStates[r.status] ?? r.status}
                      </p>
                      <dl className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
                        {(r.refundEvidenceVersion === 1 ? totalsLabels : legacyLabels).map(
                          ([key, label]) => (
                            <div key={key} className="flex flex-wrap justify-between gap-2">
                              <dt>{label}</dt>
                              <dd className="break-words" data-testid={"statement-row-" + key}>
                                {money(r[key])}
                              </dd>
                            </div>
                          ),
                        )}
                      </dl>
                      {r.refundReviewRequired && (
                        <p className="text-sm" data-testid="statement-row-refund-review">
                          환불 확인 필요 · 정산 보류
                        </p>
                      )}
                      {r.refundedAt && (
                        <p className="break-words text-sm">
                          환불 시각 기록:{" "}
                          {new Date(r.refundedAt).toLocaleString("ko-KR", {
                            timeZone: "Asia/Seoul",
                          })}
                        </p>
                      )}
                      <Link
                        to="/booking/$bookingId"
                        params={{ bookingId: r.bookingId }}
                        className="text-sm underline"
                      >
                        예약 보기
                      </Link>
                    </article>
                  ))
                )}
              </div>
              {manage && data?.admin && (
                <form className="space-y-3 border-t pt-4" onSubmit={(e) => e.preventDefault()}>
                  <label className="block space-y-1">
                    검토 사유
                    <input
                      minLength={5}
                      maxLength={500}
                      className={catalogFieldClass}
                      value={reviewReason}
                      disabled={mutation.pending}
                      onChange={(e) => setReviewReason(e.target.value)}
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {(["reviewed", "needs_review"] as const).map((state) => (
                      <Button
                        key={state}
                        type="button"
                        variant="outline"
                        disabled={
                          mutation.pending ||
                          detail.loading ||
                          reviewReason.trim().length < 5 ||
                          (state === "reviewed" && !statement.freshness?.current)
                        }
                        onClick={() => {
                          const body = {
                            id: statement.id,
                            revision: statement.revision,
                            state,
                            reason: reviewReason,
                            sourceHash: statement.sourceHash,
                            calculationVersion: statement.calculationVersion ?? 1,
                            policyVersion: statement.policySnapshotVersion ?? null,
                          };
                          void mutation.run(
                            "statement-review:" + statement.id,
                            body,
                            async (requestId) =>
                              check(await review({ data: { ...body, requestId } })),
                            (saved) => {
                              reviewDraft.clear();
                              result.reload();
                              detail.reload();
                              refreshMonthly((v) => v + 1);
                              setFeedback(
                                saved.statement.freshness?.current
                                  ? saved.replayed
                                    ? "이전 검토 요청을 확인했어요."
                                    : "검토 상태를 저장했어요."
                                  : "원자료가 바뀌었어요. 다시 계산해 주세요.",
                              );
                            },
                          );
                        }}
                      >
                        {statementStateLabels[state]}
                      </Button>
                    ))}
                  </div>
                </form>
              )}
              <details>
                <summary className="cursor-pointer">처리 이력</summary>
                <ol className="mt-3 space-y-2">
                  {statement.history.map((a) => (
                    <li key={a.id} className="break-words text-sm">
                      {auditLabels[a.action] ?? a.action} ·{" "}
                      {new Date(a.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
                      <p>{a.reason}</p>
                    </li>
                  ))}
                </ol>
              </details>
            </>
          )}
        </section>
      )}
    </div>
  );
}
