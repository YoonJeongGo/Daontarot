import { z } from "zod";
const uuid = z.string().uuid(),
  revision = z.number().int().min(0);
export const trialFlashListSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1), mine: z.boolean().default(false) })
  .strict();
export const trialFlashIdSchema = z.object({ id: uuid }).strict();
export const trialFlashBrowseSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export type TrialFlashPublicSale = {
  id: string;
  counselorId: string;
  counselorName: string;
  title: string;
  photoUrl: string | null;
  fields: string[];
  reviewCount: number;
  productCode: "booking_30";
  method: "booking";
  durationMin: 30;
  startsAt: string;
  endsAt: string;
  referencePrice: number | null;
  trialPrice: number;
  discountPercent: number | null;
  remaining: number;
  phase: "scheduled" | "available" | "sold_out" | "ended";
  testMode: true;
};
export type TrialFlashPublicPage = {
  items: TrialFlashPublicSale[];
  page: number;
  size: number;
  total: number;
  serverTime: string;
};
export function trialFlashTimeLabel(
  sale: Pick<TrialFlashPublicSale, "phase" | "startsAt" | "endsAt">,
  serverNow: number,
) {
  const remaining =
    Date.parse(sale.phase === "scheduled" ? sale.startsAt : sale.endsAt) - serverNow;
  if (!Number.isFinite(remaining)) return "시간 확인 중";
  if (sale.phase === "ended" || (sale.phase !== "scheduled" && remaining <= 0)) return "종료";
  if (remaining <= 0) return "현재 상태 확인 중";
  const seconds = Math.ceil(remaining / 1000),
    days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600),
    minutes = Math.floor((seconds % 3600) / 60);
  return `${sale.phase === "scheduled" ? "시작까지" : "종료까지"} ${days ? `${days}일 ` : ""}${hours ? `${hours}시간 ` : ""}${minutes}분 ${seconds % 60}초`;
}
export const trialFlashSaveSchema = z
  .object({
    id: uuid.nullable(),
    previousId: uuid.nullable(),
    counselorId: uuid,
    title: z.string().trim().min(1).max(80),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    trialPrice: z.number().int().min(1),
    totalStock: z.number().int().min(1).max(10000),
    perUserLimit: z.number().int().min(1).max(20),
    holdMinutes: z.number().int().min(1).max(1440),
    revision,
    requestId: uuid,
  })
  .strict()
  .refine((v) => new Date(v.endsAt).getTime() > new Date(v.startsAt).getTime());
export const trialFlashPublishSchema = z
  .object({ id: uuid, publish: z.boolean(), revision: revision.min(1), requestId: uuid })
  .strict();
export const trialFlashClaimSchema = z
  .object({ saleId: uuid, quantity: z.number().int().min(1).max(20), requestId: uuid })
  .strict();
export const trialFlashCancelSchema = z
  .object({ claimId: uuid, revision: revision.min(1), requestId: uuid })
  .strict();
export type TrialFlashSale = {
  id: string;
  seriesId: string;
  round: number;
  counselorId: string;
  counselorName: string;
  title: string;
  productCode: "booking_30";
  method: "booking";
  durationMin: 30;
  startsAt: string;
  endsAt: string;
  referencePrice: number;
  trialPrice: number;
  totalStock: number;
  remaining: number;
  perUserLimit: number;
  holdMinutes: number;
  published: boolean;
  revision: number;
  phase: "hidden" | "scheduled" | "available" | "sold_out" | "ended";
  testMode: true;
};
export type TrialFlashClaim = {
  id: string;
  saleId: string;
  quantity: number;
  status: "held" | "cancelled" | "expired";
  snapshot: TrialFlashSale;
  expiresAt: string;
  revision: number;
  createdAt: string;
  saleAvailable: boolean;
};
export type TrialFlashPage<T> = {
  actorId: string;
  items: T[];
  total: number;
  page: number;
  size: number;
  serverTime: string;
};
export type TrialFlashManagement = {
  actorId: string;
  serverTime: string;
  counselors: { id: string; name: string; active: boolean; price: number }[];
  items: TrialFlashSale[];
};
export const trialFlashPhases: Record<TrialFlashSale["phase"], string> = {
  hidden: "미게시",
  scheduled: "시작 전",
  available: "신청 가능",
  sold_out: "매진",
  ended: "종료",
};
export const trialFlashClaimStatuses: Record<TrialFlashClaim["status"], string> = {
  held: "확보 중",
  cancelled: "취소",
  expired: "만료",
};
export function trialFlashError(message: string) {
  if (message.includes("AUTH_REQUIRED")) return "다시 로그인해 주세요.";
  if (message.includes("FORBIDDEN")) return "이 작업을 할 권한이 없어요.";
  if (message.includes("SELF_CLAIM")) return "본인 상품은 신청할 수 없어요.";
  if (message.includes("USER_LIMIT")) return "1인 신청 수량을 초과했어요.";
  if (message.includes("STOCK_BELOW_HELD")) return "확보 중인 수량보다 적게 설정할 수 없어요.";
  if (message.includes("INVALID_PRICE")) return "시험 가격은 기준가 이하로 입력해 주세요.";
  if (message.includes("ROUND_CONFLICT")) return "이전 회차를 중지한 뒤 새 회차를 만들어 주세요.";
  if (message.includes("CONFLICT")) return "내용이 변경됐어요. 최신 내용을 확인해 주세요.";
  if (message.includes("FUTURE_REQUIRED")) return "앞으로의 시작 시간을 선택해 주세요.";
  if (message.includes("SOLD_OUT")) return "남은 수량이 부족해요.";
  if (message.includes("UNAVAILABLE") || message.includes("ENDED"))
    return "지금 신청할 수 없는 시험 특가예요.";
  return "요청을 처리하지 못했어요. 입력 내용을 확인해 주세요.";
}
const readNotices = new Set([
  "다시 로그인해 주세요.",
  "이 작업을 할 권한이 없어요.",
  "지금 신청할 수 없는 시험 특가예요.",
]);
export function safeTrialFlashReadError(error: unknown) {
  if (error instanceof Error) {
    if (error.message === "계정이 변경되었습니다.") return "다시 로그인해 주세요.";
    if (readNotices.has(error.message)) return error.message;
  }
  return "시험 특가를 불러오지 못했어요. 다시 시도해 주세요.";
}
