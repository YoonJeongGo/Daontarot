import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  PAYMENT_HISTORY_SIZE,
  paymentHistoryDateBounds,
  paymentHistoryQuerySchema,
  paymentHistoryReadError,
  paymentHistoryRowSchema,
  type PaymentHistoryResult,
} from "./payment-history";

// Personal history intentionally excludes receipts, account details, provider keys and notes.
export const paymentHistoryProjection =
  "id,user_id,created_at,booking_date,booking_time,party_size,duration_min,status,price,payment_status,paid_at,deposit_reported_at,deposit_flagged_at,payment_route,cancelled_at,refund_amount,refunded_at,payment_environment,confirmation_basis,tarotists(name)";
// Generated database types predate the existing payment-environment columns.
// Keep the read adapter narrow and validate every returned row below.
type HistoryRead = {
  eq: (
    column: "user_id" | "status" | "payment_status" | "payment_environment",
    value: string,
  ) => HistoryRead;
  gte: (column: "created_at", value: string) => HistoryRead;
  lt: (column: "created_at", value: string) => HistoryRead;
  order: (column: "created_at" | "id", options: { ascending: false }) => HistoryRead;
  range: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown[] | null; count: number | null; error: unknown }>;
};
type HistoryReader = {
  from: (table: "bookings") => {
    select: (columns: string, options: { count: "exact" }) => HistoryRead;
  };
};
export const paymentHistoryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => paymentHistoryQuerySchema.parse(raw))
  .handler(async ({ context, data }): Promise<PaymentHistoryResult> => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Vary", "Authorization");
    try {
      // RLS remains authoritative. This additional restriction also limits privileged callers
      // to their own personal history, regardless of admin/counselor read policies.
      let query = (context.supabase as unknown as HistoryReader)
        .from("bookings")
        .select(paymentHistoryProjection, { count: "exact" })
        .eq("user_id", context.userId);
      if (data.status === "cancelled") query = query.eq("status", "cancelled");
      else if (data.status !== "all") query = query.eq("payment_status", data.status);
      if (data.environment !== "all") query = query.eq("payment_environment", data.environment);
      const bounds = paymentHistoryDateBounds(data);
      if (bounds.from) query = query.gte("created_at", bounds.from);
      if (bounds.until) query = query.lt("created_at", bounds.until);
      const offset = (data.page - 1) * PAYMENT_HISTORY_SIZE;
      const result = await query
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + PAYMENT_HISTORY_SIZE - 1);
      if (
        result.error ||
        result.data === null ||
        !Number.isInteger(result.count) ||
        result.count! < 0 ||
        result.data.length > PAYMENT_HISTORY_SIZE
      )
        throw Error(paymentHistoryReadError);
      const rows = paymentHistoryRowSchema.array().parse(result.data);
      if (
        rows.some((row) => row.user_id !== context.userId) ||
        new Set(rows.map((row) => row.id)).size !== rows.length ||
        (result.count! < offset + rows.length && rows.length > 0)
      )
        throw Error(paymentHistoryReadError);
      return {
        actorId: context.userId,
        total: result.count!,
        page: data.page,
        size: PAYMENT_HISTORY_SIZE,
        items: rows.map(({ user_id: _owner, tarotists, ...row }) => ({
          ...row,
          counselorName: tarotists?.name ?? null,
        })),
      };
    } catch {
      throw Error(paymentHistoryReadError);
    }
  });
