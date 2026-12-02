import { describe, expect, it, vi } from "vitest";
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (input: unknown) => unknown) => (input: { data: unknown; context: unknown }) =>
        fn({ ...input, data: validate(input.data) }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
import {
  statementReviewFn,
  statementMonthlyFn,
  statementMonthlyExportFn,
} from "./settlement-statements.functions";
const id = "10000000-0000-4000-8000-000000000001";
const input = { counselorId: id, policyId: id, from: "2026-09", to: "2026-10" };
const call = async (fn: unknown, rpc: unknown, data: unknown) =>
  (fn as (input: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { userId: id, supabase: { rpc } },
  });
describe("statement server source identity and caller-bound export", () => {
  it("sends snapshot hash, calculation/policy versions and review CAS as the authenticated caller", async () => {
    const rpc = vi.fn(async () => ({ data: { actorId: id }, error: null }));
    const data = {
      id,
      state: "reviewed",
      revision: 3,
      reason: "현재 원자료 확인",
      requestId: id,
      sourceHash: "a".repeat(64),
      calculationVersion: 2,
      policyVersion: 9,
    };
    await call(statementReviewFn, rpc, data);
    expect(rpc).toHaveBeenCalledWith("statement_review_current", {
      _id: id,
      _state: "reviewed",
      _revision: 3,
      _reason: data.reason,
      _request_id: id,
      _source_hash: data.sourceHash,
      _calculation_version: 2,
      _policy_version: 9,
    });
    await expect(call(statementReviewFn, rpc, { ...data, plannedAmount: 999 })).rejects.toThrow();
  });
  it("refuses export when a newer monthly snapshot replaced the graph's source", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        actorId: id,
        from: input.from,
        to: input.to,
        months: [
          { period: "2026-09", statement: null },
          { period: "2026-10", statement: { id } },
        ],
      },
      error: null,
    }));
    await expect(
      call(statementMonthlyExportFn, rpc, { ...input, expectedStatementIds: [null, null] }),
    ).rejects.toThrow("다른 검토가 먼저 저장됐어요");
  });
  it("exports server totals from the same selected ids, never client supplied totals", async () => {
    const statement = {
      id,
      sourceHash: "a".repeat(64),
      createdAt: "2026-10-29T00:00:00Z",
      calculationVersion: 2,
      policySnapshotVersion: 1,
      state: "unreviewed",
      freshness: { current: true, reasons: [] },
      totals: {
        bookingAmount: 10001,
        reportedAmount: 0,
        verifiedReceiptAmount: 10001,
        testReceiptAmount: 0,
        refundAmount: 0,
        completedRefundAmount: 0,
        pendingRefundAmount: 0,
        plannedAmount: 6667,
      },
    };
    const rpc = vi.fn(async () => ({
      data: {
        actorId: id,
        from: input.from,
        to: input.to,
        months: [
          { period: "2026-09", statement: null },
          { period: "2026-10", statement },
        ],
      },
      error: null,
    }));
    const r = await call(statementMonthlyExportFn, rpc, {
      ...input,
      expectedStatementIds: [null, id],
    });
    expect(r.csv).toContain('"6667"');
    expect(r.csv).toContain('"명세 없음"');
    expect(rpc).toHaveBeenCalledWith("statement_monthly", {
      _counselor_id: id,
      _policy_id: id,
      _from: input.from,
      _to: input.to,
    });
    await expect(call(statementMonthlyFn, rpc, { ...input, from: "2024-01" })).rejects.toThrow();
  });
});
