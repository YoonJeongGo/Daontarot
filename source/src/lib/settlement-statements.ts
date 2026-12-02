import { z } from "zod";
import { AUTHENTICATION_REQUIRED_MESSAGE } from "./request-feedback";
export const statementMonth = z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/);
export const statementDashboardSchema = z.object({ period: statementMonth }).strict();
const monthlyFields = z
  .object({
    counselorId: z.string().uuid(),
    policyId: z.string().uuid(),
    from: statementMonth,
    to: statementMonth,
  })
  .strict();
const validMonthlyRange = (v: { from: string; to: string }) => {
  const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
  return index(v.to) >= index(v.from) && index(v.to) - index(v.from) < 24;
};
export const statementMonthlySchema = monthlyFields.refine(
  validMonthlyRange,
  "조회 기간은 24개월 이내로 선택해 주세요.",
);
export const statementMonthlyExportSchema = monthlyFields
  .extend({ expectedStatementIds: z.array(z.string().uuid().nullable()).min(1).max(24) })
  .refine(validMonthlyRange, "조회 기간은 24개월 이내로 선택해 주세요.");
export const statementPolicySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    commissionBps: z.number().int().min(0).max(10000),
    reason: z.string().trim().min(5).max(500),
    requestId: z.string().uuid(),
  })
  .strict();
export const statementCalculateSchema = statementDashboardSchema
  .extend({
    counselorId: z.string().uuid(),
    policyId: z.string().uuid(),
    requestId: z.string().uuid(),
  })
  .strict();
export const statementIdSchema = z.object({ id: z.string().uuid() }).strict();
export const statementReviewSchema = statementIdSchema
  .extend({
    state: z.enum(["reviewed", "needs_review"]),
    sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
    calculationVersion: z.number().int().min(1),
    policyVersion: z.number().int().positive().nullable(),
    revision: z.number().int().min(1),
    reason: z.string().trim().min(5).max(500),
    requestId: z.string().uuid(),
  })
  .strict();
export const statementExportSchema = statementIdSchema
  .extend({ requestId: z.string().uuid() })
  .strict();
export type StatementTotals = {
  bookings: number;
  bookingAmount: number;
  reportedAmount: number;
  verifiedReceiptAmount: number;
  testReceiptAmount: number;
  refundAmount: number;
  completedRefundAmount?: number;
  pendingRefundAmount?: number;
  refundReviewCount?: number;
  refundEvidenceVersion?: 1;
  plannedAmount: number;
};
export type StatementPolicy = { id: string; name: string; version: number; commissionBps: number };
export type StatementRow = {
  bookingId: string;
  customerId: string;
  customerLabel: string;
  date: string;
  time: string;
  status: string;
  bookingAmount: number;
  reportedAmount: number;
  verifiedReceiptAmount: number;
  testReceiptAmount: number;
  refundAmount: number;
  completedRefundAmount?: number;
  pendingRefundAmount?: number;
  refundedAt?: string | null;
  refundReviewRequired?: boolean;
  refundEvidenceVersion?: 1;
  plannedAmount: number;
  paymentStatus: string;
  environment: string;
  confirmationBasis: string;
  updatedAt: string;
};
export type Statement = {
  id: string;
  counselorId: string;
  counselorName: string;
  period: string;
  policy: StatementPolicy;
  sourceHash: string;
  rows: StatementRow[];
  totals: StatementTotals;
  state: "unreviewed" | "reviewed" | "needs_review";
  revision: number;
  createdAt: string;
  calculationVersion?: number;
  policySnapshotVersion?: number | null;
  freshness?: { current: boolean; reasons: string[] };
  history: { id: number; action: string; reason: string; createdAt: string }[];
};
export type StatementMonthly = {
  actorId: string;
  counselorId: string;
  policyId: string;
  from: string;
  to: string;
  months: { period: string; statement: Omit<Statement, "rows" | "history"> | null }[];
};
export type StatementResult = {
  actorId: string;
  statement: Statement;
  reused?: boolean;
  replayed?: boolean;
};
export type StatementDashboard = {
  actorId: string;
  admin: boolean;
  period: string;
  counselors: { id: string; name: string }[];
  policies: StatementPolicy[];
  statements: {
    id: string;
    counselorId: string;
    counselorName: string;
    state: Statement["state"];
    createdAt: string;
    policyVersion: number;
    totals: StatementTotals;
  }[];
};
export const statementStateLabels = {
  unreviewed: "검토 전",
  reviewed: "검토 완료",
  needs_review: "재검토",
};
export function statementError(message: string) {
  if (message.includes("STATEMENT_STALE"))
    return "원자료나 계산 기준이 바뀌었어요. 다시 계산한 뒤 검토해 주세요.";
  if (message.includes("STATEMENT_DISABLED")) return "명세 조회를 사용할 수 없습니다.";
  if (message.includes("STATEMENT_FORBIDDEN")) return "명세를 확인할 권한이 없습니다.";
  if (message.includes("STATEMENT_AUTH_REQUIRED")) return "로그인이 필요합니다.";
  if (message.includes("STATEMENT_CONFLICT"))
    return "다른 검토가 먼저 저장됐어요. 다시 불러와 주세요.";
  if (message.includes("REQUEST_CONFLICT"))
    return "이전 요청과 내용이 달라요. 입력을 확인해 주세요.";
  if (message.includes("STATEMENT_INVALID")) return "입력 내용과 조회 기간을 확인해 주세요.";
  return "명세를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
const statementReadMessages = new Set([
  AUTHENTICATION_REQUIRED_MESSAGE,
  ...[
    "STATEMENT_DISABLED",
    "STATEMENT_FORBIDDEN",
    "STATEMENT_AUTH_REQUIRED",
    "STATEMENT_INVALID",
  ].map(statementError),
]);
export function safeStatementReadError(error: unknown) {
  if (error instanceof Error && error.message === "계정이 변경되었습니다.")
    return AUTHENTICATION_REQUIRED_MESSAGE;
  return error instanceof Error && statementReadMessages.has(error.message)
    ? error.message
    : "명세를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
}
/** Spreadsheet formula cells are neutralized before quoting. No HTML or URLs. */
export function statementCsv(statement: Statement): string {
  const cell = (value: string | number) => {
    let text = String(value);
    if (/^[\s]*[=+\-@]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const current = statement.totals.refundEvidenceVersion === 1;
  const rows: (string | number)[][] = [
    [
      current ? "시험 명세 · 송금 없음" : "이전 계산 명세 · 재계산 필요 · 송금 없음",
      statement.period,
      "규칙",
      statement.policy.version,
      "공제율(%)",
      statement.policy.commissionBps / 100,
    ],
    [
      "명세",
      statement.id ?? "",
      "계산 시각",
      statement.createdAt ?? "",
      "계산 버전",
      statement.calculationVersion ?? "이전 계산",
      "원자료 해시",
      statement.sourceHash ?? "",
      "원자료 상태",
      statement.freshness?.current ? "현재 일치" : "재계산 필요",
      "검토 상태",
      statementStateLabels[statement.state] ?? "검토 전",
    ],
    [
      "예약",
      "고객",
      "날짜",
      "상태",
      "예약금액",
      current ? "고객 입금보고 총액" : "이전 입금보고 계산액",
      current ? "검증된 총수납" : "이전 수납 계산액",
      current ? "시험 입금 총액" : "이전 시험입금 계산액",
      current ? "환불 기록" : "이전 환불 계산액",
      "환불 처리완료",
      "환불 미완료",
      "환불 시각 기록",
      "환불 검토",
      current ? "시험 정산예정" : "이전 정산 계산액",
      "결제상태",
      "수납근거",
      "결제환경",
    ],
  ];
  for (const r of statement.rows)
    rows.push([
      r.bookingId,
      r.customerLabel,
      r.date + " " + r.time,
      r.status,
      r.bookingAmount,
      r.reportedAmount,
      r.verifiedReceiptAmount,
      r.testReceiptAmount,
      r.refundAmount,
      current ? (r.completedRefundAmount ?? "미구분") : "미구분",
      current ? (r.pendingRefundAmount ?? "미구분") : "미구분",
      current ? (r.refundedAt ?? "") : "미구분",
      current ? (r.refundReviewRequired ? "확인 필요 · 정산 보류" : "보류 없음") : "재계산 필요",
      r.plannedAmount,
      r.paymentStatus,
      r.confirmationBasis,
      r.environment,
    ]);
  return "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n");
}

export const statementMoneyLabels = [
  ["bookingAmount", "예약 금액"],
  ["reportedAmount", "고객 입금 보고 총액"],
  ["verifiedReceiptAmount", "검증된 총수납"],
  ["testReceiptAmount", "시험 입금 총액"],
  ["refundAmount", "환불 기록"],
  ["completedRefundAmount", "기록상 환불 처리 완료"],
  ["pendingRefundAmount", "환불 예정·미완료"],
  ["plannedAmount", "시험 정산 예정"],
] as const;
export function statementMonthlyCsv(value: StatementMonthly): string {
  const quote = (v: string | number) =>
    '"' +
    String(v)
      .replace(/^(\s*[=+\-@]|[\t\r\n])/, "'$1")
      .replaceAll('"', '""') +
    '"';
  const lines: (string | number)[][] = [
    ["시험 명세 · 송금 없음", value.from, value.to],
    [
      "월",
      "명세",
      "정책 버전",
      "계산 버전",
      "계산 시각",
      "원자료 해시",
      "원자료 상태",
      "검토 상태",
      ...statementMoneyLabels.map(([, label]) => label),
    ],
    ...value.months.map(({ period, statement: s }) =>
      s
        ? [
            period,
            s.id,
            s.policySnapshotVersion ?? "이전 계산",
            s.calculationVersion ?? "이전 계산",
            s.createdAt,
            s.sourceHash,
            s.freshness?.current ? "현재 일치" : "재계산 필요",
            statementStateLabels[s.state],
            ...statementMoneyLabels.map(([key]) => s.totals[key] ?? "미구분"),
          ]
        : [period, "명세 없음"],
    ),
  ];
  return "\uFEFF" + lines.map((r) => r.map(quote).join(",")).join("\r\n");
}
