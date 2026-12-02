import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import * as v from "./benefit-gifts";
type Rpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};
async function call<T>(client: unknown, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (client as Rpc).rpc(name, args);
  if (error || !data) throw new Error(v.giftNotice(error?.message ?? ""));
  return data as T;
}
const giftReadInput = v.giftListSchema.extend(v.giftActor),
  giftSendInput = v.giftSendSchema.extend(v.giftActor),
  giftActionInput = v.giftRespondSchema.extend(v.giftActor);
function checkGiftActor(expectedActorId: string | undefined, actorId: string) {
  if (expectedActorId !== undefined && expectedActorId !== actorId)
    throw new Error(v.giftNotice("GIFT_ACTOR_CHANGED"));
}
export const giftDashboardFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => giftReadInput.parse(d))
  .handler(({ context, data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    checkGiftActor(data.expectedActorId, context.userId);
    return call<v.GiftDashboard>(context.supabase, "benefit_gift_dashboard", {
      _scope: data.scope,
      _page: data.page,
    });
  });
export const giftSendFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => giftSendInput.parse(d))
  .handler(({ context, data }) => {
    checkGiftActor(data.expectedActorId, context.userId);
    return call<v.GiftResult>(context.supabase, "benefit_gift_send", {
      _coupon_id: data.couponId,
      _recipient_id: data.recipientId,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
  });
export const giftRespondFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => giftActionInput.parse(d))
  .handler(({ context, data }) => {
    checkGiftActor(data.expectedActorId, context.userId);
    return call<v.GiftResult>(context.supabase, "benefit_gift_respond", {
      _id: data.id,
      _action: data.action,
      _expected_revision: data.expectedRevision,
      _request_id: data.requestId,
    });
  });
export const giftAdminDashboardFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => v.giftAdminSchema.parse(d))
  .handler(({ context, data }) =>
    call<v.GiftAdminDashboard>(context.supabase, "benefit_gift_admin_dashboard", {
      _page: data.page,
    }),
  );
