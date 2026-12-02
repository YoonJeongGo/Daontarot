import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { runCancelBooking, __testables } from "./cancel-booking-core";
export { runCancelBooking, __testables } from "./cancel-booking-core";
export type { RefundPolicy, CancelBookingResult } from "./cancel-booking-core";
export const cancelBookingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(__testables.parseInput)
  .handler(({ data, context }) =>
    runCancelBooking({ supabase: context.supabase, userId: context.userId }, data),
  );
