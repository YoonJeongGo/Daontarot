import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import {
  statementMonthlyFn,
  statementMonthlyExportFn,
} from "@/lib/settlement-statements.functions";
import {
  safeStatementReadError,
  statementMoneyLabels,
  statementStateLabels,
  statementMonthlySchema,
} from "@/lib/settlement-statements";
import { Button } from "./ui/button";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

export function StatementMonthly({
  actorId,
  counselorId,
  policyId,
  period,
  refresh,
  onSelect,
}: {
  actorId: string;
  counselorId: string;
  policyId: string;
  period: string;
  refresh: number;
  onSelect: (id: string) => void;
}) {
  const get = useServerFn(statementMonthlyFn),
    exportRows = useServerFn(statementMonthlyExportFn);
  const mutation = useSupportMutation(actorId);
  const [from, setFrom] = useState(period.slice(0, 4) + "-01"),
    [to, setTo] = useState(period);
  const [range, setRange] = useState({ from, to }),
    [error, setError] = useState("");
  const [metric, setMetric] = useState<(typeof statementMoneyLabels)[number][0]>("plannedAmount");
  const input = { counselorId, policyId, ...range };
  const result = useForumLoad(
    `statement-monthly:${actorId}:${counselorId}:${policyId}:${range.from}:${range.to}:${refresh}`,
    !!counselorId && !!policyId,
    async () => {
      const value = await get({ data: input });
      if (value.actorId !== actorId) throw Error("계정이 변경되었습니다.");
      return value;
    },
    true,
    safeStatementReadError,
  );
  const rows = result.data?.months ?? [];
  const label = statementMoneyLabels.find(([key]) => key === metric)![1];
  const max = Math.max(1, ...rows.map(({ statement }) => statement?.totals[metric] ?? 0));
  return (
    <section className="min-w-0 space-y-4 rounded-xl border p-4" aria-label="월별 명세">
      <h2 className="text-lg font-semibold">월별 명세</h2>
      <form
        className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!statementMonthlySchema.safeParse({ counselorId, policyId, from, to }).success) {
            setError("조회 기간은 24개월 이내로 선택해 주세요.");
            return;
          }
          setError("");
          setRange({ from, to });
        }}
      >
        <label className="min-w-0">
          시작 월
          <input
            type="month"
            min="2000-01"
            max="2100-12"
            required
            disabled={mutation.pending}
            className={catalogFieldClass}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="min-w-0">
          종료 월
          <input
            type="month"
            min="2000-01"
            max="2100-12"
            required
            disabled={mutation.pending}
            className={catalogFieldClass}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={!counselorId || !policyId || mutation.pending}>
          기간 조회
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      <label className="block min-w-0">
        표시 금액
        <select
          className={catalogFieldClass}
          value={metric}
          onChange={(e) => setMetric(e.target.value as typeof metric)}
        >
          {statementMoneyLabels.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      </label>
      <p className="text-sm text-muted-foreground">
        같은 상담사·규칙의 월별 최신 명세를 표시합니다. 이전 명세는 합산하지 않습니다.
      </p>
      {result.loading && <p role="status">월별 명세 조회 중</p>}
      {result.error && <CatalogFailure message={result.error} retry={result.reload} />}
      {mutation.error && <CatalogFailure message={mutation.error} />}
      {result.data && (
        <>
          <div
            role="img"
            aria-label={`${range.from}부터 ${range.to}까지 ${label} 월별 막대그래프`}
            className="space-y-3"
            data-testid="statement-monthly-chart"
          >
            {rows.map(({ period: month, statement: s }) => (
              <div
                key={month}
                className="min-w-0"
                data-period={month}
                data-statement-id={s?.id ?? ""}
                data-value={s?.totals[metric] ?? ""}
              >
                <div className="flex flex-wrap justify-between gap-x-2 text-sm">
                  <span>{month}</span>
                  <span>
                    {s
                      ? (s.totals[metric]?.toLocaleString("ko-KR") ?? "미구분") + "원"
                      : "명세 없음"}
                  </span>
                </div>
                <div className="h-3 overflow-hidden rounded bg-muted">
                  <div
                    className="h-full bg-gold"
                    style={{ width: `${Math.max(0, ((s?.totals[metric] ?? 0) / max) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <table
            className="w-full table-fixed text-left text-sm"
            data-testid="statement-monthly-table"
          >
            <caption className="sr-only">{label} 월별 명세</caption>
            <thead>
              <tr>
                <th className="w-1/3 p-1">월</th>
                <th className="w-1/3 p-1">{label}</th>
                <th className="w-1/3 p-1">상태</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ period: month, statement: s }) => (
                <tr
                  key={month}
                  className="border-t"
                  data-period={month}
                  data-statement-id={s?.id ?? ""}
                >
                  <th className="break-words p-1 font-normal" scope="row">
                    {s ? (
                      <button
                        className="break-all underline"
                        onClick={() => onSelect(s.id)}
                        aria-label={`${month} 명세 보기`}
                      >
                        {month}
                      </button>
                    ) : (
                      month
                    )}
                  </th>
                  <td className="break-all p-1">
                    {s
                      ? (s.totals[metric]?.toLocaleString("ko-KR") ?? "미구분") + "원"
                      : "명세 없음"}
                  </td>
                  <td className="break-words p-1">
                    {s ? (
                      <>
                        {statementStateLabels[s.state]}
                        {!s.freshness?.current && <span className="block">재계산 필요</span>}
                        {!!s.totals.refundReviewCount && <span className="block">정산 보류</span>}
                      </>
                    ) : (
                      "미계산"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button
            variant="outline"
            disabled={mutation.pending || result.loading}
            onClick={() =>
              void mutation.run(
                "statement-monthly-export",
                { ...input, expectedStatementIds: rows.map((r) => r.statement?.id ?? null) },
                async () => {
                  const value = await exportRows({
                    data: {
                      ...input,
                      expectedStatementIds: rows.map((r) => r.statement?.id ?? null),
                    },
                  });
                  if (value.actorId !== actorId) throw Error("계정이 변경되었습니다.");
                  return value;
                },
                (value) => {
                  const url = URL.createObjectURL(
                    new Blob([value.csv], { type: "text/csv;charset=utf-8" }),
                  );
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = value.filename;
                  a.click();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                },
              )
            }
          >
            기간 CSV 저장
          </Button>
        </>
      )}
    </section>
  );
}
