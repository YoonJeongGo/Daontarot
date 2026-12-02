import { bookingClient, dataRow } from "./booking-contracts";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Input = { bookingId: string; expectedActorId?: string };
function parseInput(raw: unknown): Input {
  const bookingId = (raw as Partial<Input> | null)?.bookingId;
  if (typeof bookingId !== "string" || !UUID_RE.test(bookingId))
    throw new Error("유효하지 않은 예약 정보예요");
  const expectedActorId = (raw as Partial<Input>).expectedActorId;
  if (expectedActorId === undefined) return { bookingId };
  if (typeof expectedActorId !== "string" || !UUID_RE.test(expectedActorId))
    throw new Error("계정을 다시 확인해 주세요.");
  return { bookingId, expectedActorId };
}
export type RefundPolicy = "full" | "none" | "not_paid" | "auto_cancel_unpaid" | "provider_review";
export type CancelBookingResult = {
  ok: true;
  bookingId: string;
  status: "cancelled";
  refundAmount: number;
  refundPolicy: RefundPolicy;
  cancelledAt: string | null;
  hoursUntilStart: number;
  alreadyCancelled: boolean;
};

// Authorization, deadline, payment snapshot and cancellation are one row-locked
// database transaction. Do not add a direct UPDATE fallback: old databases must
// fail closed until the reviewed migration is applied to the intended target.
export async function runCancelBooking(
  ctx: { supabase: unknown; userId: string },
  data: Input,
): Promise<CancelBookingResult> {
  parseInput(data);
  if (!ctx.userId) throw new Error("로그인이 필요합니다");
  if (data.expectedActorId !== undefined && data.expectedActorId !== ctx.userId)
    throw new Error("계정이 변경되었습니다. 예약을 다시 확인해 주세요.");
  const { data: rows, error } = await bookingClient(ctx.supabase).rpc("cancel_booking", {
    _booking_id: data.bookingId,
  });
  if (error) throw new Error(`예약 취소 실패: ${error.message}`);
  const row = dataRow(Array.isArray(rows) ? rows[0] : rows);
  if (
    !row ||
    row.id !== data.bookingId ||
    row.status !== "cancelled" ||
    (!row.cancelled_at && !row.already_cancelled) ||
    typeof row.already_cancelled !== "boolean" ||
    !Number.isInteger(row.refund_amount) ||
    Number(row.refund_amount) < 0 ||
    !Number.isFinite(Number(row.hours_until_start)) ||
    !["full", "none", "not_paid", "auto_cancel_unpaid", "provider_review"].includes(
      String(row.refund_policy_applied),
    )
  ) {
    throw new Error("예약 취소 결과를 확인하지 못했어요. 예약 내역을 다시 확인해주세요.");
  }
  return {
    ok: true,
    bookingId: String(row.id),
    status: "cancelled",
    refundAmount: Number(row.refund_amount),
    refundPolicy: row.refund_policy_applied as RefundPolicy,
    cancelledAt: typeof row.cancelled_at === "string" ? row.cancelled_at : null,
    hoursUntilStart: Number(row.hours_until_start),
    alreadyCancelled: Boolean(row.already_cancelled),
  };
}

export const __testables = { parseInput };
