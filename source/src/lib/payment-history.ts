import { z } from "zod";

export const PAYMENT_HISTORY_SIZE = 10;
export const paymentHistoryStatuses = ["all", "unpaid", "paid", "cancelled", "refunded"] as const;
export const paymentHistoryEnvironments = ["all", "live", "simulation", "provider_test"] as const;
export const paymentHistoryDefaults = {
  from: "",
  to: "",
  status: "all",
  environment: "all",
  page: 1,
} as const;

function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001-01-01" || value > "9998-12-31")
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const day = z.string().refine((value) => !value || validDay(value), "날짜를 확인해 주세요.");
export const paymentHistoryQuerySchema = z
  .object({
    from: day.default(""),
    to: day.default(""),
    status: z.enum(paymentHistoryStatuses).default("all"),
    environment: z.enum(paymentHistoryEnvironments).default("all"),
    page: z.number().int().min(1).max(10000).default(1),
  })
  .strict()
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    message: "시작일은 종료일보다 늦을 수 없어요.",
    path: ["to"],
  });
export type PaymentHistoryQuery = z.infer<typeof paymentHistoryQuerySchema>;
export function parsePaymentHistorySearch(raw: Record<string, unknown>): PaymentHistoryQuery {
  const from = typeof raw.from === "string" && validDay(raw.from) ? raw.from : "";
  const to = typeof raw.to === "string" && validDay(raw.to) ? raw.to : "";
  const page =
    typeof raw.page === "number"
      ? raw.page
      : typeof raw.page === "string" && /^\d+$/.test(raw.page)
        ? Number(raw.page)
        : 1;
  return {
    from: from && to && from > to ? "" : from,
    to: from && to && from > to ? "" : to,
    status: z.enum(paymentHistoryStatuses).catch("all").parse(raw.status),
    environment: z.enum(paymentHistoryEnvironments).catch("all").parse(raw.environment),
    page: Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
  };
}
export function paymentHistoryUrl(query: PaymentHistoryQuery): string {
  const value = paymentHistoryQuerySchema.parse(query);
  const params = new URLSearchParams();
  for (const field of ["from", "to", "status", "environment", "page"] as const) {
    if (value[field] !== paymentHistoryDefaults[field]) params.set(field, String(value[field]));
  }
  return "/payments/history" + (params.size ? `?${params}` : "");
}
/** Only this local list is a valid detail return. No nested URL or arbitrary origin. */
export function safePaymentHistoryReturn(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    !value.startsWith("/payments/history") ||
    value.includes("\\") ||
    [...value].some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)
  )
    return undefined;
  const url = new URL(value, "https://history.invalid");
  if (url.origin !== "https://history.invalid" || url.pathname !== "/payments/history" || url.hash)
    return undefined;
  const keys = ["from", "to", "status", "environment", "page"];
  if (
    [...url.searchParams.keys()].some(
      (key) => !keys.includes(key) || url.searchParams.getAll(key).length !== 1,
    )
  )
    return undefined;
  return paymentHistoryUrl(parsePaymentHistorySearch(Object.fromEntries(url.searchParams)));
}
export function paymentHistoryDateBounds(query: PaymentHistoryQuery) {
  return {
    from: query.from ? new Date(`${query.from}T00:00:00+09:00`).toISOString() : null,
    until: query.to
      ? new Date(new Date(`${query.to}T00:00:00+09:00`).getTime() + 86400000).toISOString()
      : null,
  };
}
const timestamp = z
  .string()
  .refine((value) => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)));
export const paymentHistoryRowSchema = z
  .object({
    id: z.uuid(),
    user_id: z.uuid(),
    created_at: timestamp,
    booking_date: z.string().refine(validDay),
    booking_time: z.string().regex(/^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/),
    party_size: z.number().int().positive(),
    duration_min: z.number().int().positive(),
    status: z.enum(["pending_payment", "confirmed", "completed", "cancelled"]),
    price: z.number().int().nonnegative(),
    payment_status: z.enum(["unpaid", "paid", "refunded"]),
    paid_at: timestamp.nullable(),
    deposit_reported_at: timestamp.nullish(),
    deposit_flagged_at: timestamp.nullish(),
    payment_route: z.string().nullish(),
    cancelled_at: timestamp.nullable(),
    refund_amount: z.number().int().nonnegative().nullable(),
    refunded_at: timestamp.nullable(),
    payment_environment: z.enum(["live", "simulation", "provider_test"]),
    confirmation_basis: z.enum([
      "unverified_legacy",
      "self_report",
      "bank_verified",
      "simulator_verified",
      "provider_verified",
    ]),
    tarotists: z.object({ name: z.string() }).strict().nullable(),
  })
  .strict();
export type PaymentHistoryRow = z.infer<typeof paymentHistoryRowSchema>;
export type PaymentHistoryItem = Omit<PaymentHistoryRow, "user_id" | "tarotists"> & {
  counselorName: string | null;
};
export type PaymentHistoryResult = {
  actorId: string;
  items: PaymentHistoryItem[];
  total: number;
  page: number;
  size: 10;
};
export const paymentHistoryReadError = "결제내역을 불러오지 못했어요. 다시 시도해 주세요.";
export const historyStatusLabels = {
  all: "전체",
  unpaid: "미결제",
  paid: "결제 기록",
  cancelled: "예약 취소",
  refunded: "환불 기록",
};
export const historyEnvironmentLabels = {
  all: "전체",
  live: "일반",
  simulation: "모의 시험",
  provider_test: "결제사 시험",
};
export function paymentEvidenceLabel(
  item: Pick<PaymentHistoryItem, "payment_environment" | "confirmation_basis">,
) {
  if (item.payment_environment === "simulation" || item.confirmation_basis === "simulator_verified")
    return "모의 시험 기록";
  if (item.payment_environment === "provider_test") return "결제사 시험 기록";
  if (item.confirmation_basis === "bank_verified") return "운영자 실입금 대조 완료";
  if (item.confirmation_basis === "self_report") return "입금 신고 · 확인 전";
  if (item.confirmation_basis === "provider_verified") return "결제사 확인 기록";
  return "결제 확인 근거 미확인";
}
export function refundEvidenceLabel(
  item: Pick<PaymentHistoryItem, "payment_status" | "refund_amount" | "refunded_at">,
) {
  if (item.payment_status === "refunded" && item.refunded_at) return "환불 완료 기록";
  if (item.refund_amount != null || item.payment_status === "refunded" || item.refunded_at)
    return "환불 금액 기록 · 완료 미확인";
  return "환불 기록 없음";
}
