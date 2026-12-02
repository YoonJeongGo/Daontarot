import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./settlement-statements";
type Client = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function rpc<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Client).rpc(name, args);
  if (error || data === null) throw Error(v.statementError(error?.message ?? ""));
  return data as T;
}
export const statementDashboardFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementDashboardSchema.parse(x))
  .handler(({ context, data }) =>
    rpc<v.StatementDashboard>(context.supabase, "statement_dashboard", { _period: data.period }),
  );
export const statementPolicyCreateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementPolicySchema.parse(x))
  .handler(({ context, data: d }) =>
    rpc<{ actorId: string; policyId: string }>(context.supabase, "statement_policy_create", {
      _name: d.name,
      _commission_bps: d.commissionBps,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const statementCalculateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementCalculateSchema.parse(x))
  .handler(({ context, data: d }) =>
    rpc<v.StatementResult>(context.supabase, "statement_calculate", {
      _counselor_id: d.counselorId,
      _period: d.period,
      _policy_id: d.policyId,
      _request_id: d.requestId,
    }),
  );
export const statementGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementIdSchema.parse(x))
  .handler(({ context, data }) =>
    rpc<v.StatementResult>(context.supabase, "statement_get", { _id: data.id }),
  );
export const statementReviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementReviewSchema.parse(x))
  .handler(({ context, data: d }) =>
    rpc<v.StatementResult>(context.supabase, "statement_review_current", {
      _id: d.id,
      _state: d.state,
      _revision: d.revision,
      _reason: d.reason,
      _request_id: d.requestId,
      _source_hash: d.sourceHash,
      _calculation_version: d.calculationVersion,
      _policy_version: d.policyVersion,
    }),
  );
export const statementExportFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementExportSchema.parse(x))
  .handler(async ({ context, data: d }) => {
    const result = await rpc<v.StatementResult>(context.supabase, "statement_export", {
      _id: d.id,
      _request_id: d.requestId,
    });
    return {
      actorId: result.actorId,
      filename: `statement-${result.statement.period}-${result.statement.id}.csv`,
      csv: v.statementCsv(result.statement),
    };
  });
export const statementMonthlyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementMonthlySchema.parse(x))
  .handler(({ context, data: d }) =>
    rpc<v.StatementMonthly>(context.supabase, "statement_monthly", {
      _counselor_id: d.counselorId,
      _policy_id: d.policyId,
      _from: d.from,
      _to: d.to,
    }),
  );
export const statementMonthlyExportFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((x: unknown) => v.statementMonthlyExportSchema.parse(x))
  .handler(async ({ context, data: d }) => {
    const result = await rpc<v.StatementMonthly>(context.supabase, "statement_monthly", {
      _counselor_id: d.counselorId,
      _policy_id: d.policyId,
      _from: d.from,
      _to: d.to,
    });
    if (
      JSON.stringify(result.months.map((r) => r.statement?.id ?? null)) !==
      JSON.stringify(d.expectedStatementIds)
    )
      throw Error(v.statementError("STATEMENT_CONFLICT"));
    return {
      actorId: result.actorId,
      csv: v.statementMonthlyCsv(result),
      filename: `statements-${d.from}-${d.to}.csv`,
      months: result.months,
    };
  });
