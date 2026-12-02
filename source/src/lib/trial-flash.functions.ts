import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./trial-flash";
async function call<T>(
  client: unknown,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await (
    client as {
      rpc(
        name: string,
        args: Record<string, unknown>,
      ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc(name, args);
  if (result.error || result.data == null)
    throw new Error(v.trialFlashError(result.error?.message ?? ""));
  return result.data as T;
}
export const trialFlashListFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashListSchema.parse(i))
  .handler(({ context, data }) =>
    call<v.TrialFlashPage<v.TrialFlashSale | v.TrialFlashClaim>>(
      context.supabase,
      "trial_flash_list",
      { _page: data.page, _mine: data.mine },
    ),
  );
export const browseTrialFlashFn = createServerFn({ method: "GET" })
  .inputValidator((i: unknown) => v.trialFlashBrowseSchema.parse(i))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return call<v.TrialFlashPublicPage>(publicSupabase(), "browse_trial_flash_sales", {
      _page: data.page,
    });
  });
export const getPublicTrialFlashFn = createServerFn({ method: "GET" })
  .inputValidator((i: unknown) => v.trialFlashIdSchema.parse(i))
  .handler(async ({ data }) => {
    const { publicSupabase } = await import("@/server/public-supabase");
    return call<{ sale: v.TrialFlashPublicSale; serverTime: string }>(
      publicSupabase(),
      "get_public_trial_flash_sale",
      { _id: data.id },
    );
  });
export const trialFlashGetFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashIdSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; sale: v.TrialFlashSale; myHeld: number; serverTime: string }>(
      context.supabase,
      "trial_flash_get",
      { _id: data.id },
    ),
  );
export const trialFlashManagementFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) =>
    call<v.TrialFlashManagement>(context.supabase, "trial_flash_management"),
  );
export const trialFlashSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashSaveSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; sale: v.TrialFlashSale }>(context.supabase, "trial_flash_save", {
      _sale_id: data.id,
      _previous_id: data.previousId,
      _counselor_id: data.counselorId,
      _title: data.title,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
      _trial_price: data.trialPrice,
      _total_stock: data.totalStock,
      _per_user_limit: data.perUserLimit,
      _hold_minutes: data.holdMinutes,
      _expected_revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const trialFlashPublishFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashPublishSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; sale: v.TrialFlashSale }>(context.supabase, "trial_flash_publish", {
      _id: data.id,
      _publish: data.publish,
      _expected_revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const trialFlashClaimFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashClaimSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; claim: v.TrialFlashClaim }>(context.supabase, "trial_flash_claim", {
      _sale_id: data.saleId,
      _quantity: data.quantity,
      _request_id: data.requestId,
    }),
  );
export const trialFlashCancelFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashCancelSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; claim: v.TrialFlashClaim }>(context.supabase, "trial_flash_cancel", {
      _claim_id: data.claimId,
      _expected_revision: data.revision,
      _request_id: data.requestId,
    }),
  );
export const trialFlashAuditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => v.trialFlashIdSchema.parse(i))
  .handler(({ context, data }) =>
    call<{ actorId: string; items: { action: string; revision: number; createdAt: string }[] }>(
      context.supabase,
      "trial_flash_audit",
      { _sale_id: data.id },
    ),
  );
