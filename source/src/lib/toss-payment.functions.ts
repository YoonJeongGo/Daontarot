import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Legacy PG exports retained for old return routes. Only the isolated test
 * integration is authorized. This module has no charge request or live-key
 * fallback; a success URL cannot approve any payment. */
export function rejectLegacyTossPayment(): never {
  throw new Error("기존 PG 승인 경로는 비활성 상태입니다. 격리된 결제 테스트 화면을 이용해주세요.");
}
export type PreparePaymentResult = {
  orderId: string;
  orderName: string;
  amount: number;
  bookingId: string;
};
export type ConfirmPaymentResult = {
  ok: true;
  bookingId: string;
  amount: number;
  method: string | null;
  receiptUrl: string | null;
  alreadyPaid: boolean;
  paid: boolean;
};
export const prepareTossPaymentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const bookingId = (raw as { bookingId?: string })?.bookingId ?? "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookingId))
      throw new Error("유효하지 않은 예약 정보예요");
    return { bookingId };
  })
  .handler(async (): Promise<PreparePaymentResult> => rejectLegacyTossPayment());
export const confirmTossPaymentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    const o = (raw ?? {}) as { paymentKey?: string; orderId?: string; amount?: number };
    if (
      typeof o.paymentKey !== "string" ||
      !o.paymentKey ||
      typeof o.orderId !== "string" ||
      !o.orderId ||
      !Number.isSafeInteger(o.amount) ||
      Number(o.amount) <= 0
    )
      throw new Error("결제 정보가 올바르지 않아요");
    return { paymentKey: o.paymentKey, orderId: o.orderId, amount: Number(o.amount) };
  })
  .handler(async (): Promise<ConfirmPaymentResult> => rejectLegacyTossPayment());
