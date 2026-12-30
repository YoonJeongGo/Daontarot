import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "./booking-contracts";

const stamp = z.string().refine((s) => Number.isFinite(Date.parse(s)));
const ticket = z.object({
  id: z.guid(),
  bookingId: z.guid(),
  openedAt: stamp,
  issue: z.enum(["late", "silent", "disconnected"]),
  remedy: z.enum(["help", "alternative", "refund"]),
  status: z.enum(["open", "pending", "refunded", "assisted", "close"]),
  reviewedAt: stamp.nullable(),
  escalatedAt: stamp.nullable(),
  originalRemedy: z.enum(["help", "alternative"]).nullable(),
  responded: z.boolean(),
  response: z.enum(["delayed", "connected", "disconnected", "absent"]).nullable(),
});
const review = ticket.extend({
  amount: z.number().int().positive(),
  counselor: z.string(),
  instant: z.boolean(),
  automaticMiss: z.boolean(),
  opensAt: stamp,
  endsAt: stamp,
  finishedAt: stamp.nullable(),
  guestJoined: z.boolean(),
  teacherJoined: z.boolean(),
  guestJoinedAt: stamp.nullable(),
  teacherJoinedAt: stamp.nullable(),
  guestFirstAt: stamp.nullable(),
  teacherFirstAt: stamp.nullable(),
  note: z.string().nullable(),
  reviewer: z.guid().nullable(),
});
export type TimeCase = z.infer<typeof ticket>;
export type TimeReview = z.infer<typeof review>;
export type Response = NonNullable<TimeCase["response"]>;
export type Verdict = "assisted" | "close" | "approve";
export const issues = {
  late: "입장 지연 또는 미입장",
  silent: "입장 후 무응답",
  disconnected: "상담 중 연결 끊김",
};
export const remedies = { help: "연결 도움", alternative: "대체 시간 협의", refund: "환불 검토" };
export const statuses = {
  open: "검토 중",
  pending: "환불 승인 · 송금 대기",
  refunded: "환불 완료 기록",
  assisted: "도움 처리 완료",
  close: "환불 없이 검토 종료",
};
export const responses = {
  delayed: "입장이 늦었어요",
  connected: "상담을 진행했어요",
  disconnected: "연결에 문제가 있었어요",
  absent: "상담하지 못했어요",
};
const clock = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export const timeLabel = (s: string) => clock.format(new Date(s));
const errors: Record<string, string> = {
  AUTH: "현재 계정의 접근 권한을 확인해 주세요.",
  INVALID: "요청 내용과 확인 항목을 다시 살펴보세요.",
  CHANGED: "이미 처리됐거나 상태가 달라졌어요. 새로고침해 주세요.",
  MISS: "미응답·환불 목록에서 먼저 처리해 주세요.",
  UNAVAILABLE:
    "입금 확인 후 상담 시작 시각부터 요청할 수 있어요. 취소된 건은 고객센터로 문의해 주세요.",
};
class TimeError extends Error {}
export function timeError(error: unknown) {
  return error instanceof TimeError
    ? error.message
    : "처리 상태를 확인할 수 없어요. 새로고침한 뒤 접수 내역을 확인해 주세요.";
}

async function request<T extends z.ZodType<TimeCase>>(
  actor: string,
  schema: T,
  action: string,
  args: Record<string, unknown>,
) {
  const { data, error } = await bookingClient(supabase).rpc("consult_time_protection", {
    _actor: actor,
    _action: action,
    ...args,
  });
  if (error) throw new TimeError(errors[error.message] ?? timeError(null));
  const result = z
    .object({ actorId: z.guid(), items: z.array(schema).max(20), hasMore: z.boolean() })
    .safeParse(data);
  if (!result.success || result.data.actorId !== actor) throw new TimeError(errors.AUTH);
  if (
    action !== "list" &&
    (result.data.items.length > 1 ||
      (action !== "mine" && !result.data.items.length) ||
      result.data.items.some(
        (x) => x.bookingId !== args._booking || (args._case && x.id !== args._case),
      ))
  )
    throw new TimeError(errors.AUTH);
  return result.data;
}
export function myTimeCase(actor: string, booking: string) {
  return request(actor, ticket, "mine", { _booking: booking });
}
export function openTimeCase(
  actor: string,
  booking: string,
  issue: TimeCase["issue"],
  remedy: TimeCase["remedy"],
) {
  return request(actor, ticket, "request", { _booking: booking, _issue: issue, _remedy: remedy });
}
export function escalateTimeCase(actor: string, item: TimeCase) {
  return request(actor, ticket, "escalate", {
    _case: item.id,
    _booking: item.bookingId,
    _ack: true,
  });
}
export function respondToTimeCase(actor: string, item: TimeCase, response: Response) {
  return request(actor, ticket, "respond", {
    _booking: item.bookingId,
    _case: item.id,
    _issue: response,
  });
}
export function timeQueue(actor: string, history: boolean, offset: number) {
  return request(actor, review, "list", { _history: history, _offset: offset });
}
export function decideTimeCase(
  actor: string,
  item: TimeReview,
  action: Verdict,
  note: string,
  ack: boolean,
) {
  if (
    !ack ||
    note.trim().length < 5 ||
    note.trim().length > 300 ||
    item.status !== "open" ||
    (action === "approve" && (item.remedy !== "refund" || item.automaticMiss))
  )
    throw new TimeError(errors.INVALID);
  return request(actor, review, action, {
    _booking: item.bookingId,
    _case: item.id,
    _ack: ack,
    _remedy: item.remedy,
    _issue: item.response,
    _note: note.trim(),
    _amount: action === "approve" ? item.amount : null,
  });
}
