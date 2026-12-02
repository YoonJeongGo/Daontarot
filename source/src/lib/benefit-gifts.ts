import { z } from "zod";
import { defaultStringifySearch } from "@tanstack/router-core";
const id = z.string().uuid();
export type GiftSearch = { scope?: "sent"; page?: number };
export function parseGiftSearch(raw: Record<string, unknown>): GiftSearch {
  const search: GiftSearch = {};
  if (raw.scope === "sent") search.scope = "sent";
  const page =
    typeof raw.page === "string" && /^\d{1,5}$/.test(raw.page) ? Number(raw.page) : raw.page;
  if (typeof page === "number" && Number.isInteger(page) && page > 1 && page <= 10000)
    search.page = page;
  return search;
}
export function giftReturn(search: GiftSearch) {
  return "/gifts" + defaultStringifySearch(parseGiftSearch(search));
}
export const giftListSchema = z
  .object({
    scope: z.enum(["received", "sent"]),
    page: z.number().int().min(1).max(10000).default(1),
  })
  .strict();
export const giftSendSchema = z
  .object({
    couponId: id,
    recipientId: id,
    expectedRevision: z.number().int().positive(),
    requestId: id,
  })
  .strict();
export const giftRespondSchema = z
  .object({
    id,
    action: z.enum(["accept", "decline", "cancel"]),
    expectedRevision: z.number().int().positive(),
    requestId: id,
  })
  .strict();
export const giftAdminSchema = z
  .object({ page: z.number().int().min(1).max(10000).default(1) })
  .strict();
export const giftActor = { expectedActorId: id.optional() };
export type GiftState = "pending" | "accepted" | "declined" | "cancelled";
export type GiftAction = "sent" | Exclude<GiftState, "pending">;
export type GiftResult = { id: string; revision: number; status: GiftState };
export type GiftItem = GiftResult & {
  couponId: string;
  title: string;
  policyVersion: number;
  senderAlias: string;
  recipientAlias: string;
  direction: "sent" | "received";
  couponStatus: "available" | "used" | "returned" | "expired";
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  events: { id: number; action: GiftAction; createdAt: string }[];
};
export type GiftDashboard = {
  testMode: true;
  items: GiftItem[];
  recipients: { id: string; alias: string }[];
  sendableCoupons: {
    id: string;
    title: string;
    revision: number;
    expiresAt: string;
    policyVersion: number;
  }[];
  scope: "received" | "sent";
  page: number;
  total: number;
  size: number;
};
export type GiftAdminDashboard = {
  testMode: true;
  items: {
    id: number;
    giftId: string;
    couponId: string;
    senderId: string;
    recipientId: string;
    actorId: string;
    action: GiftAction;
    status: GiftState;
    createdAt: string;
    policyVersion: number;
    title: string;
  }[];
  page: number;
  total: number;
  size: number;
};
export const giftStateLabel: Record<GiftState, string> = {
  pending: "수령 대기",
  accepted: "수령 완료",
  declined: "수령 거절",
  cancelled: "보내기 취소",
};
export const giftActionLabel: Record<GiftAction, string> = {
  sent: "선물을 보냈어요",
  accepted: "선물을 받았어요",
  declined: "수령을 거절했어요",
  cancelled: "보내기를 취소했어요",
};
export function giftNotice(code: string) {
  const messages: Record<string, string> = {
    GIFT_ACTOR_CHANGED: "계정이 변경됐어요. 다시 불러와 주세요.",
    GIFT_INVALID: "선택한 내용을 확인해 주세요.",
    GIFT_RECIPIENT_UNAVAILABLE: "현재 이 회원에게 선물할 수 없어요.",
    GIFT_NOT_FOUND: "이 선물을 찾을 수 없어요.",
    GIFT_CONFLICT: "선물 상태가 변경됐어요. 새로 불러와 주세요.",
    GIFT_NOT_USABLE: "사용 가능한 쿠폰을 선택해 주세요.",
    GIFT_NOT_SENDABLE: "이미 보내거나 받은 쿠폰은 다시 보낼 수 없어요.",
    GIFT_EXPIRED: "쿠폰의 사용 기간이 지났어요.",
    BENEFIT_UNAVAILABLE: "지금은 선물을 이용할 수 없어요.",
    SUPPORT_FORBIDDEN: "접근 권한이 없어요.",
    SUPPORT_AUTH_REQUIRED: "다시 로그인해 주세요.",
    SUPPORT_REQUEST_CONFLICT: "다른 요청과 겹쳤어요. 새로 불러와 주세요.",
  };
  return (
    Object.entries(messages).find(([key]) => code.includes(key))?.[1] ??
    "선물을 처리하지 못했어요. 잠시 후 다시 시도해 주세요."
  );
}
export function giftReadNotice(error: unknown) {
  if (typeof Response !== "undefined" && error instanceof Response) {
    if (error.status === 401) return giftNotice("SUPPORT_AUTH_REQUIRED");
    if (error.status === 403) return giftNotice("SUPPORT_FORBIDDEN");
  }
  const known = [
    "SUPPORT_AUTH_REQUIRED",
    "SUPPORT_FORBIDDEN",
    "GIFT_ACTOR_CHANGED",
    "BENEFIT_UNAVAILABLE",
  ].map(giftNotice);
  return error instanceof Error && known.includes(error.message)
    ? error.message
    : "선물함을 불러오지 못했어요. 다시 불러와 주세요.";
}
