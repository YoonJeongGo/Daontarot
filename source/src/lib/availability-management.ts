import { bookingClient, dataRow } from "./booking-contracts";
import { isValidDateKey, normalizeTime } from "./booking-slots";

export type ExceptionKind = "closed" | "override" | "blocked";
export type ScheduleException = {
  id: string;
  tarotist_id: string;
  schedule_date: string;
  kind: ExceptionKind;
  start_time: string | null;
  end_time: string | null;
  slot_duration_min: number;
  reason: string;
  revision: number;
  is_active: boolean;
  updated_at: string;
};
export type ScheduleConflict = {
  booking_id: string;
  date: string;
  time: string;
  duration_min: number;
  status: string;
};
export type AuditEntry = {
  id: number;
  action: string;
  occurred_at: string;
  actor_id: string;
  internal_note?: string;
  reason_code?: string;
};
export type CustomerRelationship = {
  customer_id: string;
  display_label: string;
  booking_count: number;
  last_booking_date: string;
};
export type CustomerBlock = {
  customer_id: string;
  tarotist_id: string;
  is_active: boolean;
  reason_code: string;
  internal_note: string;
  revision: number;
  updated_at: string;
};
export const blockReasons = {
  abuse: "폭언·모욕",
  harassment: "지속적인 괴롭힘",
  safety: "안전 위협",
  repeated_no_show: "반복된 무단 불참",
  other: "기타 상담 운영 사유",
} as const;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function requireIdentifier(value: string) {
  if (!uuidPattern.test(value)) throw new Error("유효하지 않은 식별자입니다");
  return value;
}
export function requireReason(value: string) {
  const reason = value.trim();
  if (!reason || reason.length > 500) throw new Error("사유를 1~500자로 입력해주세요");
  return reason;
}
export type SaveScheduleInput = {
  id: string;
  tarotistId: string;
  date: string;
  kind: ExceptionKind;
  start: string;
  end: string;
  step: number;
  reason: string;
  expectedRevision?: number;
};
export function parseScheduleInput(input: SaveScheduleInput) {
  requireIdentifier(input.id);
  requireIdentifier(input.tarotistId);
  if (!isValidDateKey(input.date) || !["closed", "override", "blocked"].includes(input.kind))
    throw new Error("날짜와 일정 종류를 확인해주세요");
  const start = input.kind === "closed" ? null : normalizeTime(input.start);
  const end = input.kind === "closed" ? null : normalizeTime(input.end);
  if (input.kind !== "closed" && (!start || !end || start >= end))
    throw new Error("종료 시각은 시작 시각보다 늦어야 합니다");
  if (!Number.isInteger(input.step) || input.step < 5 || input.step > 240)
    throw new Error("슬롯 간격은 5~240분이어야 합니다");
  return {
    _id: input.id,
    _tarotist_id: input.tarotistId,
    _date: input.date,
    _kind: input.kind,
    _start: start,
    _end: end,
    _step: input.step,
    _reason: requireReason(input.reason),
    _expected_revision: input.expectedRevision ?? null,
  };
}
async function call(rawClient: unknown, name: string, args: Record<string, unknown>) {
  // The client carries the current caller's JWT. The guarded RPC independently
  // checks ownership/admin permissions; no service-role client exists here.
  const result = await bookingClient(rawClient).rpc(name, args);
  if (result.error) throw new Error(result.error.message);
  if (result.data === null || result.data === undefined)
    throw new Error("서버 응답을 확인하지 못했습니다");
  return result.data;
}
export async function listScheduleExceptions(
  client: unknown,
  tarotistId: string,
  from: string,
  to: string,
) {
  requireIdentifier(tarotistId);
  if (!isValidDateKey(from) || !isValidDateKey(to)) throw new Error("조회 날짜를 확인해주세요");
  const data = dataRow(
    await call(client, "list_tarotist_schedule_exceptions", {
      _tarotist_id: tarotistId,
      _from: from,
      _to: to,
    }),
  );
  if (!data || !Array.isArray(data.exceptions) || !Array.isArray(data.history))
    throw new Error("일정 응답이 올바르지 않습니다");
  return {
    exceptions: data.exceptions as ScheduleException[],
    history: data.history as AuditEntry[],
  };
}
export async function saveScheduleException(client: unknown, input: SaveScheduleInput) {
  const data = dataRow(
    await call(client, "save_tarotist_schedule_exception", parseScheduleInput(input)),
  );
  const saved = dataRow(data?.exception);
  if (
    !saved ||
    saved.id !== input.id ||
    saved.is_active !== true ||
    !Number.isInteger(saved.revision) ||
    !Array.isArray(data?.conflicts)
  )
    throw new Error("저장 결과를 확인하지 못했습니다");
  return {
    exception: data.exception as ScheduleException,
    conflicts: data.conflicts as ScheduleConflict[],
  };
}
export async function removeScheduleException(
  client: unknown,
  row: ScheduleException,
  reason: string,
) {
  const result = await call(client, "remove_tarotist_schedule_exception", {
    _id: requireIdentifier(row.id),
    _expected_revision: row.revision,
    _reason: requireReason(reason),
  });
  const saved = dataRow(result);
  if (!saved || saved.id !== row.id || saved.is_active !== false)
    throw new Error("해제 결과를 확인하지 못했습니다");
  return result;
}
export async function listCustomerBlocks(client: unknown, tarotistId: string) {
  const id = requireIdentifier(tarotistId);
  const [relationships, raw] = await Promise.all([
    call(client, "list_tarotist_customer_relationships", { _tarotist_id: id }),
    call(client, "list_tarotist_customer_blocks", { _tarotist_id: id }),
  ]);
  const data = dataRow(raw);
  if (
    !Array.isArray(relationships) ||
    !data ||
    !Array.isArray(data.blocks) ||
    !Array.isArray(data.history)
  )
    throw new Error("고객 관리 응답이 올바르지 않습니다");
  return {
    relationships: relationships as CustomerRelationship[],
    blocks: data.blocks as CustomerBlock[],
    history: data.history as AuditEntry[],
  };
}
export async function setCustomerBlock(
  client: unknown,
  input: {
    tarotistId: string;
    customerId: string;
    blocked: boolean;
    reasonCode: string;
    internalNote: string;
    expectedRevision?: number;
  },
) {
  if (!Object.hasOwn(blockReasons, input.reasonCode)) throw new Error("차단 사유를 선택해주세요");
  const result = await call(client, "set_tarotist_customer_block", {
    _tarotist_id: requireIdentifier(input.tarotistId),
    _customer_id: requireIdentifier(input.customerId),
    _blocked: input.blocked,
    _reason_code: input.reasonCode,
    _internal_note: requireReason(input.internalNote),
    _expected_revision: input.expectedRevision ?? null,
  });
  const saved = dataRow(result);
  if (
    !saved ||
    saved.customer_id !== input.customerId ||
    saved.tarotist_id !== input.tarotistId ||
    saved.is_active !== input.blocked
  )
    throw new Error("차단 처리 결과를 확인하지 못했습니다");
  return result;
}
