import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
type Rpc = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};
const requestSchema = z.object({
  id: z.string(),
  booking_id: z.string(),
  old_amount: z.number(),
  quoted_amount: z.number(),
  target_duration_min: z.number(),
  target_party_size: z.number(),
  reason: z.string(),
  state: z.string(),
  created_at: z.string(),
  review_note: z.string().nullable(),
  payment_environment: z.string(),
});
export type AdjustmentRequest = z.infer<typeof requestSchema>;
const statusSchema = z.object({
  requests: z.array(requestSchema),
  canOverride: z.boolean(),
  overrideReasons: z.array(z.string()),
  policyVersion: z.string(),
});
export type BookingPolicyStatus = z.infer<typeof statusSchema>;
async function call(client: unknown, name: string, args: Record<string, unknown>) {
  const result = await (client as Rpc).rpc(name, args);
  if (result.error)
    throw Error("요청을 처리하지 못했습니다. 권한·예약 상태·정책을 확인한 뒤 다시 시도해주세요.");
  return result.data;
}
const adjustmentInput = z.object({
  bookingId: z.string().uuid(),
  requestId: z.string().uuid(),
  durationMin: z.number().int().min(30).max(240).multipleOf(30),
  partySize: z.number().int().min(1).max(6),
  reason: z.string().trim().min(2).max(500),
});
export const requestBookingAdjustmentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: z.infer<typeof adjustmentInput>) => adjustmentInput.parse(v))
  .handler(async ({ data, context }) =>
    requestSchema.parse(
      await call(context.supabase, "request_booking_adjustment", {
        _booking_id: data.bookingId,
        _request_id: data.requestId,
        _duration_min: data.durationMin,
        _party_size: data.partySize,
        _reason: data.reason,
      }),
    ),
  );
export const bookingPolicyStatusFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: { bookingId?: string }) =>
    z.object({ bookingId: z.string().uuid().optional() }).parse(v),
  )
  .handler(async ({ data, context }) =>
    statusSchema.parse(
      await call(context.supabase, "get_booking_policy_requests", {
        _booking_id: data.bookingId ?? null,
      }),
    ),
  );
const reviewInput = z.object({
  requestId: z.string().uuid(),
  state: z.enum(["reviewed", "declined"]),
  note: z.string().trim().min(2).max(500),
});
export const reviewBookingAdjustmentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: z.infer<typeof reviewInput>) => reviewInput.parse(v))
  .handler(async ({ data, context }) =>
    requestSchema.parse(
      await call(context.supabase, "review_booking_adjustment", {
        _request_id: data.requestId,
        _state: data.state,
        _note: data.note,
      }),
    ),
  );
const overrideInput = z.object({
  bookingId: z.string().uuid(),
  requestId: z.string().uuid(),
  expectedAmount: z.number().int().nonnegative(),
  reasonCode: z.string().min(1),
  reason: z.string().trim().min(10).max(500),
  acknowledgeDeadline: z.literal(true),
});
export const overrideCancelBookingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: z.infer<typeof overrideInput>) => overrideInput.parse(v))
  .handler(async ({ data, context }) => {
    const result = await call(context.supabase, "override_cancel_booking", {
      _booking_id: data.bookingId,
      _request_id: data.requestId,
      _expected_amount: data.expectedAmount,
      _reason_code: data.reasonCode,
      _reason: data.reason,
      _acknowledge_deadline: data.acknowledgeDeadline,
    });
    return z
      .object({
        bookingId: z.string().uuid(),
        status: z.literal("cancelled"),
        originalAmount: z.number(),
        paidAt: z.string().nullable(),
        refundState: z.string(),
        moneyMoved: z.literal(false),
        policyVersion: z.string(),
      })
      .parse(result);
  });
