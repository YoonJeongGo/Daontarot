import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const uuid = z.string().uuid();
const timestamp = z.string().refine((s) => Number.isFinite(Date.parse(s)));
const price = z.number().int().positive();
export const ticketLabels = {
  queued: "수락 대기",
  declined: "이번 접수가 종료됐어요",
  withdrawn: "대기 취소",
  expired: "대기 시간 만료",
  pending_payment: "입금 보고 대기",
  confirmed: "입장 가능",
  cancelled: "취소됨",
  completed: "상담 완료",
  ended: "입장 시간 종료",
} as const;
const snapshot = z.object({
  actorId: uuid,
  serverTime: timestamp,
  discipline: z
    .object({
      activeUntil: timestamp.nullable(),
      latest: z
        .object({
          action: z.enum(["warn", "suspend", "lift"]),
          reason: z.string(),
          createdAt: timestamp,
          until: timestamp.nullable(),
        })
        .nullable(),
    })
    .optional(),
  offers: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      price,
      online: z.boolean(),
      free: z.boolean(),
      waiting: z.number().int().nonnegative(),
      mine: z.boolean(),
    }),
  ),
  items: z.array(
    z.object({
      id: uuid,
      counselorId: uuid,
      name: z.string(),
      label: z.string(),
      bookingId: uuid.nullable(),
      price,
      state: z.enum(
        Object.keys(ticketLabels) as [keyof typeof ticketLabels, ...(keyof typeof ticketLabels)[]],
      ),
      position: z.number().int().nonnegative(),
      deadline: timestamp,
      verifyBy: timestamp.nullish(),
      reportedAt: timestamp.nullish(),
      flaggedAt: timestamp.nullish(),
      createdAt: timestamp,
    }),
  ),
});
export type Snapshot = z.infer<typeof snapshot>;
export type Offer = Snapshot["offers"][number];
export type Ticket = Snapshot["items"][number];
export type Command =
  | { action: "request"; offer: Offer; nonce: string }
  | { action: "withdraw" | "decline" | "accept"; ticket: Ticket }
  | { action: "open" | "close" | "pulse" | "desk" | "list" };
type Api = {
  rpc(
    name: "instant_consult",
    params: Record<string, unknown>,
  ): {
    abortSignal(
      s: AbortSignal,
    ): PromiseLike<{ data: unknown; error: null | { code?: string; message?: string } }>;
  };
};
const reasons: Record<string, string> = {
  AUTH: "이 계정으로 접근할 수 없어요. 로그인과 선생님 프로필을 확인해 주세요.",
  PRICE: "상담료가 바뀌었어요. 금액을 다시 확인하고 새로 신청해 주세요.",
  UNAVAILABLE: "현재 수락할 수 없는 시간이에요. 다른 선생님이나 예약 상담을 이용해 주세요.",
  ORDER: "먼저 신청한 손님부터 수락해 주세요.",
  DUPLICATE: "진행 중인 신청이 있어요. 내 신청을 확인해 주세요.",
  CHANGED: "상담 상태가 바뀌었어요. 최신 상태를 확인해 주세요.",
  LIMIT: "신청이 많아요. 잠시 후 다시 시도해 주세요.",
  OFFER: "일정 관리에서 1명 예약 접수를 열고 상담료를 확인해 주세요.",
  SUSPENDED: "새 실시간 접수가 정지됐어요. 선생님 상담실의 운영 안내를 확인해 주세요.",
  CUSTOMER_SUSPENDED:
    "실시간 신청이 일시 제한됐어요. 알림에서 사유와 기간을 확인하세요. 기존 예약은 그대로 이용할 수 있어요.",
  CONTACT: "입금 보고에 필요한 연락처를 마이페이지의 프로필 편집에서 먼저 등록해 주세요.",
};
export class DeskError extends Error {
  constructor(public code: string) {
    super(reasons[code] ?? "상담 상태를 확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요.");
  }
}
export async function syncDesk(
  actor: string,
  profile: string | null,
  lease: string,
  cmd: Command,
  signal: AbortSignal,
) {
  const teacher = cmd.action !== "list" && cmd.action !== "request" && cmd.action !== "withdraw";
  const { data, error } = await (supabase as unknown as Api)
    .rpc("instant_consult", {
      _actor: actor,
      _action: cmd.action,
      _lease: lease,
      _counselor:
        "ticket" in cmd ? cmd.ticket.counselorId : "offer" in cmd ? cmd.offer.id : profile,
      _request: "ticket" in cmd ? cmd.ticket.id : "nonce" in cmd ? cmd.nonce : null,
      _price: "offer" in cmd ? cmd.offer.price : null,
    })
    .abortSignal(signal);
  if (error) throw new DeskError(error.code === "42501" ? "AUTH" : (error.message ?? ""));
  const result = snapshot.safeParse(data);
  if (
    !result.success ||
    result.data.actorId !== actor ||
    (teacher &&
      (!profile ||
        result.data.items.some((t) => t.counselorId !== profile) ||
        result.data.offers.length !== 1 ||
        result.data.offers[0].id !== profile))
  )
    throw new DeskError("AUTH");
  return result.data;
}
export function ticketLabel(t: Ticket) {
  if (t.state === "pending_payment" && t.flaggedAt) return "입금 내역 확인 필요";
  if (t.state === "pending_payment" && t.reportedAt) return "입금 확인 중";
  return ticketLabels[t.state];
}
export function activeTicket(t: Ticket) {
  return t.state === "queued" || t.state === "confirmed" || t.state === "pending_payment";
}
export function timeLeft(until: string, now: number) {
  const n = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}
