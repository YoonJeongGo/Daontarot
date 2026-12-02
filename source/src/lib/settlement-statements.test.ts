import { describe, expect, it } from "vitest";
import {
  statementCalculateSchema,
  statementCsv,
  statementMonth,
  statementReviewSchema,
  safeStatementReadError,
  statementError,
  type Statement,
} from "./settlement-statements";
describe("statement input and safe spreadsheet export", () => {
  it("accepts calendar months and rejects client totals, payout states and invalid revisions", () => {
    expect(statementMonth.safeParse("2026-10").success).toBe(true);
    expect(statementMonth.safeParse("2026-13").success).toBe(false);
    const uid = "10000000-0000-4000-8000-000000000001";
    expect(
      statementCalculateSchema.safeParse({
        counselorId: uid,
        period: "2026-10",
        policyId: uid,
        requestId: uid,
        plannedAmount: 1,
      }).success,
    ).toBe(false);
    expect(
      statementReviewSchema.safeParse({
        id: uid,
        state: "paid",
        revision: 1,
        reason: "지급 완료 차단",
        requestId: uid,
      }).success,
    ).toBe(false);
  });
  it("neutralizes spreadsheet formulas and quotes commas/newlines without exporting private auth data", () => {
    const statement = {
      period: "2026-10",
      totals: { refundEvidenceVersion: 1 },
      policy: { version: 1, commissionBps: 1250 },
      rows: [
        {
          bookingId: "id",
          customerLabel: '  =1+1,"이름"\n줄',
          date: "2026-10-01",
          time: "10:00",
          status: "completed",
          bookingAmount: 30000,
          reportedAmount: 0,
          verifiedReceiptAmount: 30000,
          testReceiptAmount: 0,
          refundAmount: 0,
          completedRefundAmount: 0,
          pendingRefundAmount: 0,
          refundedAt: null,
          refundReviewRequired: false,
          refundEvidenceVersion: 1,
          paymentStatus: "paid",
          plannedAmount: 26250,
          confirmationBasis: "provider_verified",
          environment: "live",
        },
      ],
    } as Statement;
    const csv = statementCsv(statement);
    expect(csv).toContain('"\'  =1+1,""이름""\n줄"');
    expect(csv).toContain("시험 명세 · 송금 없음");
    expect(csv).toContain('"공제율(%)","12.5"');
    expect(csv).toContain('"검증된 총수납"');
    expect(csv).toContain('"환불 처리완료","환불 미완료","환불 시각 기록","환불 검토"');
    expect(csv).not.toContain("customerId");
  });
  it("exports pending refunds and missing completion separately and marks old snapshots for recalculation", () => {
    const statement = {
      period: "2026-10",
      policy: { version: 1, commissionBps: 1250 },
      totals: { refundEvidenceVersion: 1 },
      rows: [
        {
          bookingId: "id",
          customerLabel: "고객",
          date: "2026-10-01",
          time: "10:00",
          status: "completed",
          bookingAmount: 30000,
          reportedAmount: 0,
          verifiedReceiptAmount: 30000,
          testReceiptAmount: 0,
          refundAmount: 5000,
          completedRefundAmount: 0,
          pendingRefundAmount: 5000,
          refundedAt: null,
          refundReviewRequired: true,
          refundEvidenceVersion: 1,
          plannedAmount: 0,
          paymentStatus: "paid",
          confirmationBasis: "provider_verified",
          environment: "live",
        },
      ],
    } as Statement;
    expect(statementCsv(statement)).toContain(
      '"5000","0","5000","","확인 필요 · 정산 보류","0","paid"',
    );
    const legacy = {
      ...statement,
      totals: { ...statement.totals, refundEvidenceVersion: undefined },
    };
    const csv = statementCsv(legacy);
    expect(csv).toContain("이전 계산 명세 · 재계산 필요 · 송금 없음");
    expect(csv).toContain("이전 수납 계산액");
    expect(csv).toContain('"미구분","미구분","미구분","재계산 필요"');
    expect(csv).not.toContain("검증된 총수납");
    expect(csv).not.toContain("undefined");
  });
  it("uses only exact statement notices and masks raw or forged detailed errors", () => {
    expect(safeStatementReadError(new Error(statementError("STATEMENT_DISABLED")))).toBe(
      "명세 조회를 사용할 수 없습니다.",
    );
    expect(
      safeStatementReadError(new Error("명세를 확인할 권한이 없습니다. private row secret")),
    ).not.toContain("secret");
    expect(safeStatementReadError({ message: "private database error" })).not.toContain("database");
  });
});
