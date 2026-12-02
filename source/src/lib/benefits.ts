import { z } from "zod";

export function benefitViewSearch(raw: Record<string, unknown>): {
  view?: "points" | "coupons" | "passes";
  page?: number;
  noteSupport?: true;
} {
  if (raw.view === "points") {
    const page =
      typeof raw.page === "number" || (typeof raw.page === "string" && /^\d{1,5}$/.test(raw.page))
        ? Number(raw.page)
        : 1;
    return Number.isInteger(page) && page > 1 && page <= 10000
      ? { view: "points", page }
      : { view: "points" };
  }
  if (raw.view === "passes") return trialPassSearch(raw.noteSupport);
  return raw.view === "coupons" ? { view: "coupons" } : {};
}

export function trialPassSearch(noteSupport: unknown = false) {
  return {
    view: "passes" as const,
    ...(noteSupport === true || noteSupport === "true" ? { noteSupport: true as const } : {}),
  };
}
export function trialPassHref(noteSupport: unknown = false) {
  return (
    "/benefits?view=passes" + (trialPassSearch(noteSupport).noteSupport ? "&noteSupport=true" : "")
  );
}

export function benefitPointHref(page: number) {
  return "/benefits?view=points" + (page > 1 ? "&page=" + page : "");
}

const id = z.string().uuid();
export const consultPassOffers = z.array(z.object({ counselorId: id, name: z.string() }));
const passIdentity = z.object({ expectedActorId: id }).strict();
export const consultPassRead = passIdentity;
export const consultPassExchange = passIdentity.extend({ id, requestId: id });
export const consultPassUsageRead = passIdentity.extend({ id });
export const consultPassApply = consultPassExchange.extend({ bookingId: id });
const trialBooking = z.object({
  bookingId: id,
  date: z.string(),
  time: z.string(),
});
export const consultPassUsage = z.object({
  actorId: id,
  id,
  eligible: z.array(trialBooking),
  history: z.array(
    trialBooking.extend({
      appliedAt: z.string().datetime({ offset: true }),
      returnedAt: z.string().datetime({ offset: true }).nullable(),
    }),
  ),
});
export const consultPassApplied = z.object({ actorId: id, id, bookingId: id });
export const consultPassWallet = z.object({
  actorId: id,
  items: z.array(
    z.object({
      id,
      counselorId: id,
      name: z.string().nullable(),
      exchangedAt: z.string().datetime({ offset: true }).nullable(),
    }),
  ),
});
export const consultPassReceipt = z.object({
  actorId: id,
  id,
  exchangedAt: z.string().datetime({ offset: true }),
});
export const benefitPageSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export const benefitPointPageSchema = benefitPageSchema.extend({ expectedActorId: id });
export const benefitRequestSchema = z.object({ requestId: id }).strict();
export const benefitExchangeSchema = z.object({ policyId: id, requestId: id }).strict();
export const benefitCouponSchema = z
  .object({
    id,
    action: z.enum(["use", "undo_use", "return"]),
    expectedRevision: z.number().int().positive(),
    requestId: id,
  })
  .strict();
export const benefitPolicySchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    attendancePoints: z.number().int().min(1).max(1000),
    couponCost: z.number().int().min(1).max(100000),
    totalStock: z.number().int().min(1).max(10000),
    perUserLimit: z.number().int().min(1).max(20),
    validDays: z.number().int().min(1).max(365),
  })
  .strict();
export const benefitCreatePolicySchema = z
  .object({ policy: benefitPolicySchema, requestId: id })
  .strict();
export const benefitSelectPolicySchema = z
  .object({ policyId: id.nullable(), expectedRevision: z.number().int().positive(), requestId: id })
  .strict();
export type BenefitPolicyInput = z.infer<typeof benefitPolicySchema>;
export type BenefitAttendResult = { balance: number; day: string };
export type BenefitExchangeResult = { id: string; revision: number; balance: number };
export type BenefitCouponResult = BenefitExchangeResult & {
  status: "available" | "used" | "returned";
};
export type BenefitSelectResult = { activePolicyId: string | null; revision: number };
export type BenefitPolicy = BenefitPolicyInput & {
  id: string;
  version: number;
  createdAt: string;
  issued?: number;
};
export type BenefitCoupon = {
  policyId?: string;
  targeted?: boolean;
  giftPending?: boolean;
  giftReceived?: boolean;
  canReturn?: boolean;
  id: string;
  title: string;
  policyVersion: number;
  cost: number;
  status: "available" | "used" | "returned" | "expired";
  revision: number;
  expiresAt: string;
  issuedAt: string;
};
export type BenefitEvent = {
  ownerId?: string | null;
  actorId?: string;
  couponId?: string | null;
  id: number;
  kind:
    | "attendance"
    | "exchange"
    | "use"
    | "undo_use"
    | "return"
    | "policy_created"
    | "policy_selected"
    | "policy_paused";
  points: number;
  balanceAfter: number | null;
  createdAt: string;
  policyVersion: number | null;
};
export type BenefitDashboard = {
  available: boolean;
  testMode: true;
  policy?: BenefitPolicy | null;
  balance?: number;
  attendedToday?: boolean;
  day?: string;
  coupons?: BenefitCoupon[];
  events?: BenefitEvent[];
  total?: number;
  page?: number;
  size?: number;
  stockRemaining?: number | null;
  myPolicyIssued?: number;
};
export type BenefitPointHistory =
  | { available: false }
  | {
      available: true;
      balance: number;
      events: BenefitEvent[];
      total: number;
      page: number;
      size: number;
    };
export type BenefitAdminDashboard = {
  available: boolean;
  testMode: true;
  activePolicyId: string | null;
  revision: number;
  policies: BenefitPolicy[];
  events: BenefitEvent[];
  total: number;
  page: number;
  size: number;
  participants: number;
};
export const benefitEventLabel: Record<BenefitEvent["kind"], string> = {
  attendance: "출석 적립",
  exchange: "쿠폰 교환",
  use: "쿠폰 시험 사용",
  undo_use: "사용 취소",
  return: "교환 취소",
  policy_created: "정책 등록",
  policy_selected: "정책 시작",
  policy_paused: "신규 발급 중지",
};
export const benefitCouponLabel: Record<BenefitCoupon["status"], string> = {
  available: "사용 가능",
  used: "사용함",
  returned: "교환 취소됨",
  expired: "기간 만료",
};
export function benefitNotice(code: string): string {
  const messages: Record<string, string> = {
    BENEFIT_ACTOR_CHANGED: "계정이 변경됐어요. 다시 불러와 주세요.",
    COUPON_TARGET_UNAVAILABLE: "상담사나 쿠폰 조건이 변경됐어요.",
    COUPON_QUOTE_REQUIRED: "시험 견적에서 적용하거나 취소해 주세요.",
    GIFT_PENDING: "선물 수령을 기다리는 쿠폰이에요.",
    GIFT_NO_POINT_RETURN: "받은 선물은 포인트로 되돌릴 수 없어요.",
    BENEFIT_UNAVAILABLE: "지금은 혜택을 이용할 수 없어요.",
    BENEFIT_ALREADY_ATTENDED: "오늘 출석은 이미 기록됐어요.",
    BENEFIT_PAUSED: "새로운 적립과 교환이 잠시 중지됐어요.",
    BENEFIT_POLICY_CHANGED: "혜택 조건이 변경됐어요. 새로 불러와 주세요.",
    BENEFIT_SOLD_OUT: "발급 수량이 모두 소진됐어요.",
    BENEFIT_LIMIT: "이번 혜택의 발급 한도에 도달했어요.",
    BENEFIT_BALANCE: "교환에 필요한 포인트가 부족해요.",
    BENEFIT_NOT_FOUND: "이 혜택을 찾을 수 없어요.",
    BENEFIT_CONFLICT: "다른 창에서 변경됐어요. 새로 불러와 주세요.",
    BENEFIT_NOT_USABLE: "현재 상태에서는 처리할 수 없어요.",
    BENEFIT_INVALID: "입력값을 확인해 주세요.",
    SUPPORT_AUTH_REQUIRED: "다시 로그인해 주세요.",
    SUPPORT_FORBIDDEN: "접근 권한이 없어요.",
    SUPPORT_REQUEST_CONFLICT: "다른 요청과 겹쳤어요. 새로 불러와 주세요.",
  };
  return (
    Object.entries(messages).find(([key]) => code.includes(key))?.[1] ??
    "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요."
  );
}

export function safeBenefitReadError(error: unknown): string {
  if (typeof Response !== "undefined" && error instanceof Response) {
    if (error.status === 401) return benefitNotice("SUPPORT_AUTH_REQUIRED");
    if (error.status === 403) return benefitNotice("SUPPORT_FORBIDDEN");
  }
  const notices = [
    benefitNotice("SUPPORT_AUTH_REQUIRED"),
    benefitNotice("SUPPORT_FORBIDDEN"),
    benefitNotice("BENEFIT_ACTOR_CHANGED"),
  ];
  return error instanceof Error && notices.includes(error.message)
    ? error.message
    : "혜택을 불러오지 못했어요. 다시 불러와 주세요.";
}
