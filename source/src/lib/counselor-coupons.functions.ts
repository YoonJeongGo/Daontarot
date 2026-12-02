import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./counselor-coupons";
type Client = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await (client as Client).rpc(name, args);
  if (error || !data) throw Error(v.couponNotice(error?.message ?? ""));
  return data as T;
}
export const counselorCouponListFn = createServerFn({ method: "GET" })
  .inputValidator((raw: unknown) => v.couponValidate(v.couponListSchema, raw))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return call<v.CouponOfferPage>(publicSupabase(), "counselor_coupon_list", {
      _counselor_id: data.counselorId,
    });
  });
export const counselorCouponAdminFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) => call<v.CouponAdmin>(context.supabase, "counselor_coupon_admin"));
export const counselorCouponCreateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.couponValidate(v.couponOfferSchema, raw))
  .handler(({ data: d, context }) =>
    call<v.CouponOffer>(context.supabase, "counselor_coupon_create", {
      _counselor_id: d.counselorId,
      _policy: d.policy,
      _discount_amount: d.discountAmount,
      _starts_at: d.startsAt,
      _ends_at: d.endsAt,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const counselorCouponPublishFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.couponValidate(v.couponPublishSchema, raw))
  .handler(({ data: d, context }) =>
    call<v.CouponOffer>(context.supabase, "counselor_coupon_publish", {
      _policy_id: d.policyId,
      _publish: d.publish,
      _expected_revision: d.expectedRevision,
      _reason: d.reason,
      _request_id: d.requestId,
    }),
  );
export const couponQuoteDashboardFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) => call<v.QuoteDashboard>(context.supabase, "coupon_quote_dashboard"));
export const couponQuoteCreateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.couponValidate(v.quoteCreateSchema, raw))
  .handler(({ data: d, context }) =>
    call<v.CouponQuote>(context.supabase, "coupon_quote_create", {
      _coupon_id: d.couponId,
      _counselor_id: d.counselorId,
      _product_code: d.productCode,
      _quantity: d.quantity,
      _request_id: d.requestId,
    }),
  );
export const couponQuoteActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => v.couponValidate(v.quoteActionSchema, raw))
  .handler(({ data: d, context }) =>
    call<v.CouponQuote>(context.supabase, "coupon_quote_action", {
      _id: d.id,
      _action: d.action,
      _expected_revision: d.expectedRevision,
      _request_id: d.requestId,
    }),
  );
