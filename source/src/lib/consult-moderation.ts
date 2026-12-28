import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "./booking-contracts";

const id = z.string().uuid();
const stamp = z.string().refine((s) => Number.isFinite(Date.parse(s)));
const count = z.number().int().nonnegative();
const miss = z.object({
  bookingId: id,
  kind: z.enum(["unanswered", "teacher_absent", "both_absent"]),
  amount: count,
  occurredAt: stamp,
  guestJoined: z.boolean(),
  teacherJoined: z.boolean(),
  status: z.enum(["open", "refund_pending", "refunded", "closed"]),
});
const review = miss.extend({
  id,
  bookingId: id.nullable(),
  counselorId: id,
  counselorName: z.string(),
  ownerId: id,
  customerId: id,
  customerName: z.string(),
  reason: z.string().nullable(),
  reviewerId: id.nullable(),
  reviewedAt: stamp.nullable(),
  requestedAt: stamp,
  acceptedAt: stamp.nullable(),
  reportedAt: stamp.nullable(),
  depositor: z.string().nullable(),
  history: z.array(
    z.object({
      action: z.enum(["close", "approve_refund", "record_refund"]),
      reason: z.string(),
      reviewerId: id,
      reviewedAt: stamp,
    }),
  ),
});
const person = z.object({
  id,
  label: z.string(),
  ownerId: id.nullable(),
  activeUntil: stamp.nullable(),
  bookingBlocks: count,
  inquiryBlocks: count,
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ actorId: id, items: z.array(item), hasMore: z.boolean() });
const log = z.object({
  actorId: id,
  revision: count,
  activeUntil: stamp.nullable(),
  events: z.array(
    z.object({
      id,
      action: z.enum(["warn", "suspend", "lift"]),
      createdAt: stamp,
      until: stamp.nullable(),
      reason: z.string(),
      actorId: id.nullable(),
    }),
  ),
});
const teacher = log.extend({
  counselorId: id,
  ownerId: id.nullable(),
  inquiryBlockCount: count,
  inquiryBlocks: z.array(
    z.object({ customerId: id, label: z.string(), reason: z.string(), updatedAt: stamp }),
  ),
});
const customer = log.extend({
  customerId: id,
  label: z.string(),
  sources: z.array(
    z.object({
      counselorId: id,
      name: z.string(),
      channel: z.enum(["booking", "inquiry"]),
      category: z.string(),
      note: z.string(),
      updatedAt: stamp,
    }),
  ),
});
export type MissStatus = z.infer<typeof miss>;
export type MissReview = z.infer<typeof review>;
export type Entry = z.infer<typeof person>;
export type TeacherRecord = z.infer<typeof teacher>;
export type CustomerRecord = z.infer<typeof customer>;
export type Subject =
  | { kind: "teacher"; id: string; label: string; ownerId: string | null }
  | { kind: "customer"; id: string; label: string };
export type Decision = "close" | "approve_refund" | "record_refund";
export type Action = "warn" | "suspend" | "lift";
export type DirectoryFilter = "teachers" | "blocked" | "restricted" | "customers";
export type ReviewFilter = MissReview["status"] | "all";

const messages: Record<string, string> = {
  AUTH: "접근 권한을 확인하세요. 계정이 변경됐다면 다시 로그인해 주세요.",
  INVALID: "대상과 사유, 기간을 다시 확인해 주세요.",
  CHANGED: "처리 상태가 변경됐어요. 새로고침 후 이력을 확인해 주세요.",
  AMOUNT_CHANGED: "금액이 변경됐어요. 새로고침 후 다시 확인해 주세요.",
  ACK_REQUIRED: "실제 입금이나 환불 이체를 먼저 확인해 주세요.",
};
export class ModerationError extends Error {}
export function moderationMessage(error: unknown) {
  return error instanceof ModerationError
    ? error.message
    : "결과를 확인하지 못했어요. 새로고침으로 현재 상태를 확인해 주세요.";
}
// Every RPC runs with the active user's token. Bind requests and responses to
// the account shown on screen, including responses crossing a login change.
async function call<T extends z.ZodType<{ actorId: string }>>(
  schema: T,
  actor: string,
  fn: string,
  args: Record<string, unknown>,
) {
  const { data, error } = await bookingClient(supabase).rpc(fn, { _actor: actor, ...args });
  if (error)
    throw new ModerationError(
      messages[error.message] ?? "결과를 확인하지 못했어요. 새로고침 후 이력을 확인해 주세요.",
    );
  const result = schema.safeParse(data);
  if (!result.success || result.data.actorId !== actor) throw new ModerationError(messages.AUTH);
  return result.data;
}
export async function getMyMiss(actorId: string, bookingId: string): Promise<MissStatus | null> {
  const result = await call(page(miss), actorId, "consult_misses", {
    _action: "mine",
    _booking: bookingId,
  });
  if (result.items.length > 1 || result.items.some((r) => r.bookingId !== bookingId))
    throw new ModerationError(messages.AUTH);
  return result.items[0] ?? null;
}
export function reviewList(actor: string, filter: ReviewFilter, offset: number) {
  return call(page(review), actor, "consult_misses", {
    _action: "list",
    _filter: filter,
    _offset: offset,
  });
}
export async function decideMiss(
  actor: string,
  row: MissReview,
  action: Decision,
  reason: string,
  acknowledge: boolean,
) {
  const financial = action !== "close";
  if (
    reason.trim().length < 5 ||
    (financial && (!acknowledge || !row.bookingId || row.amount <= 0)) ||
    row.status !== (action === "record_refund" ? "refund_pending" : "open")
  )
    throw new ModerationError(messages.INVALID);
  const result = await call(page(review), actor, "consult_misses", {
    _action: action,
    _request: row.id,
    _booking: row.bookingId,
    _reason: reason.trim(),
    _acknowledge: financial && acknowledge,
    _expected_amount: financial ? row.amount : null,
  });
  const saved = result.items[0];
  const status = { close: "closed", approve_refund: "refund_pending", record_refund: "refunded" }[
    action
  ];
  if (
    !saved ||
    saved.id !== row.id ||
    saved.bookingId !== row.bookingId ||
    saved.status !== status ||
    saved.amount !== row.amount
  )
    throw new ModerationError(messages.CHANGED);
  return saved;
}
export function directory(actor: string, filter: DirectoryFilter, search: string, offset: number) {
  return call(page(person), actor, "consult_directory", {
    _filter: filter,
    _search: search.trim(),
    _offset: offset,
  });
}
export type Command = {
  action: Action;
  reason: string;
  days: number | null;
  expected: number;
  nonce: string;
};
export async function discipline(
  actor: string,
  subject: Subject,
  cmd?: Command,
): Promise<TeacherRecord | CustomerRecord> {
  const args = cmd
    ? {
        _action: cmd.action,
        _reason: cmd.reason.trim(),
        _days: cmd.days,
        _expected: cmd.expected,
        _nonce: cmd.nonce,
      }
    : { _action: "list" };
  const record =
    subject.kind === "teacher"
      ? await call(teacher, actor, "teacher_discipline", {
          ...args,
          _counselor: subject.id,
          _owner: subject.ownerId,
        })
      : await call(customer, actor, "customer_discipline", { ...args, _customer: subject.id });
  if (
    "counselorId" in record
      ? subject.kind !== "teacher" ||
        record.counselorId !== subject.id ||
        record.ownerId !== subject.ownerId
      : record.customerId !== subject.id
  )
    throw new ModerationError(messages.CHANGED);
  if (cmd && (record.revision !== cmd.expected + 1 || record.events[0]?.action !== cmd.action))
    throw new ModerationError(messages.CHANGED);
  return record;
}

const summary = z.object({
  actorId: id,
  counselorId: id.nullable(),
  ownerId: id.nullable(),
  unanswered: count,
  teacherAbsent: count,
  bothAbsent: count,
  pending: count,
});
export async function reviewSummary(
  actor: string,
  counselorId: string | null = null,
  ownerId: string | null = null,
) {
  const result = await call(summary, actor, "consult_review_summary", {
    _counselor: counselorId,
    _owner: ownerId,
  });
  if (result.counselorId !== counselorId || result.ownerId !== ownerId)
    throw new ModerationError(messages.CHANGED);
  return result;
}
