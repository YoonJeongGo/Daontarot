/** 예약 결제 상태(미결제 / 결제 완료 / 환불) 표시용 공통 정의. */
export type PaymentStatus = "unpaid" | "paid" | "refunded";

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  unpaid: "미결제",
  paid: "결제 완료",
  refunded: "환불",
};

export const PAYMENT_STATUS_VARIANT: Record<
  PaymentStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  unpaid: "destructive",
  paid: "default",
  refunded: "outline",
};

export function toPaymentStatus(value: unknown): PaymentStatus {
  return value === "paid" || value === "refunded" ? value : "unpaid";
}
