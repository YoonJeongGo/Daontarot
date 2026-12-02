import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./benefits";
type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || !data) throw new Error(v.benefitNotice(error?.message ?? ""));
  return data as T;
}
export const benefitDashboardFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitPageSchema.parse(d))
  .handler(({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    return call<v.BenefitDashboard>(context.supabase, "benefit_dashboard", { _page: data.page });
  });
export const benefitPointHistoryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitPointPageSchema.parse(d))
  .handler(({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    if (data.expectedActorId !== context.userId)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    return call<v.BenefitPointHistory>(context.supabase, "benefit_point_history", {
      _page: data.page,
    });
  });
export const benefitAttendFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitRequestSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.BenefitAttendResult>(context.supabase, "benefit_attend", {
      _request_id: data.requestId,
    }),
  );
export const trialConsultPassOffersFn = createServerFn({ method: "GET" }).handler(async () => {
  setResponseHeader("Cache-Control", "no-store");
  const { publicSupabase } = await import("@/server/public-supabase");
  return v.consultPassOffers.parse(
    await call(publicSupabase(), "list_trial_consult_pass_offers", {}),
  );
});
export const myTrialConsultPassesFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.consultPassRead.parse(input))
  .handler(async ({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    if (context.userId !== data.expectedActorId)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    const wallet = v.consultPassWallet.parse(
      await call(context.supabase, "my_trial_consult_passes", {}),
    );
    if (wallet.actorId !== context.userId)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    return wallet;
  });
export const exchangeTrialConsultPassFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.consultPassExchange.parse(input))
  .handler(async ({ context, data }) => {
    if (context.userId !== data.expectedActorId)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    const receipt = v.consultPassReceipt.parse(
      await call(context.supabase, "exchange_trial_consult_pass", {
        _id: data.id,
        _request_id: data.requestId,
      }),
    );
    if (receipt.actorId !== context.userId || receipt.id !== data.id)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    return receipt;
  });
export const trialConsultPassUsageFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.consultPassUsageRead.parse(input))
  .handler(async ({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    if (context.userId !== data.expectedActorId)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    const result = v.consultPassUsage.parse(
      await call(context.supabase, "trial_consult_pass_usage", { _id: data.id }),
    );
    if (result.actorId !== context.userId || result.id !== data.id)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    return result;
  });
export const applyTrialConsultPassFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => v.consultPassApply.parse(input))
  .handler(async ({ context, data }) => {
    if (context.userId !== data.expectedActorId)
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    const result = v.consultPassApplied.parse(
      await call(context.supabase, "apply_trial_consult_pass", {
        _id: data.id,
        _booking_id: data.bookingId,
        _request_id: data.requestId,
      }),
    );
    if (
      result.actorId !== context.userId ||
      result.id !== data.id ||
      result.bookingId !== data.bookingId
    )
      throw new Error(v.benefitNotice("BENEFIT_ACTOR_CHANGED"));
    return result;
  });
export const benefitExchangeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitExchangeSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.BenefitExchangeResult>(context.supabase, "benefit_exchange", {
      _policy_id: data.policyId,
      _request_id: data.requestId,
    }),
  );
export const benefitCouponActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitCouponSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.BenefitCouponResult>(context.supabase, "benefit_coupon_action", {
      _id: data.id,
      _action: data.action,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    }),
  );
export const benefitAdminDashboardFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitPageSchema.parse(d))
  .handler(({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    return call<v.BenefitAdminDashboard>(context.supabase, "benefit_admin_dashboard", {
      _page: data.page,
    });
  });
export const benefitCreatePolicyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitCreatePolicySchema.parse(d))
  .handler(({ context, data }) =>
    call<v.BenefitPolicy>(context.supabase, "benefit_create_policy", {
      _policy: data.policy,
      _request_id: data.requestId,
    }),
  );
export const benefitSelectPolicyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.benefitSelectPolicySchema.parse(d))
  .handler(({ context, data }) =>
    call<v.BenefitSelectResult>(context.supabase, "benefit_select_policy", {
      _policy_id: data.policyId,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    }),
  );
