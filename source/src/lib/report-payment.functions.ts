import { bookingClient, dataRow } from "./booking-contracts";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { validateProfileName, validateProfilePhone } from "@/lib/profile-validation";
type Input = { bookingId: string; depositorName: string; memo?: string | null };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseInput(raw: unknown): Input {
  const obj = (raw ?? {}) as Partial<Input>;
  const bookingId = typeof obj.bookingId === "string" ? obj.bookingId : "";
  if (!UUID_RE.test(bookingId)) throw new Error("유효하지 않은 예약 정보예요");
  const depositorName = typeof obj.depositorName === "string" ? obj.depositorName.trim() : "";
  if (depositorName.length < 1 || depositorName.length > 30)
    throw new Error("입금자명을 1~30자로 입력해주세요");
  const memo = typeof obj.memo === "string" ? obj.memo.trim() : "";
  if (memo.length > 500) throw new Error("메모는 500자 이내로 입력해주세요");
  return { bookingId, depositorName, memo: memo || null };
}
export type ReportPaymentResult = {
  ok: true;
  bookingId: string;
  status: string;
  paidAt: string | null;
  reportedAt: string | null;
  depositorName: string;
  alreadyReported: boolean;
};
export async function runReportPayment(
  ctx: { supabase: unknown; userId: string },
  raw: Input,
): Promise<ReportPaymentResult> {
  const data = parseInput(raw);
  const { userId } = ctx;
  const supabase = bookingClient(ctx.supabase);
  const { data: existingData, error: loadErr } = await supabase
    .from("bookings")
    .select("id,user_id,status,paid_at,deposit_reported_at,depositor_name,contact_phone")
    .eq("id", data.bookingId)
    .maybeSingle();
  const existing = dataRow(existingData);
  if (loadErr) throw new Error(`예약 조회 실패: ${loadErr.message}`);
  if (!existing || existing.user_id !== userId)
    throw new Error("본인 예약만 입금 보고할 수 있어요");
  if (existing.status === "cancelled") throw new Error("취소된 예약에는 입금 보고를 할 수 없어요");
  if (!existing.paid_at && !existing.deposit_reported_at) {
    const { data: profileData, error: profileErr } = await supabase
      .from("profiles")
      .select("display_name,phone")
      .eq("user_id", userId)
      .maybeSingle();
    const profile = dataRow(profileData);
    if (profileErr) throw new Error(`프로필 조회 실패: ${profileErr.message}`);
    const name =
      validateProfileName(profile?.display_name) === null
        ? profile?.display_name
        : data.depositorName;
    const phone =
      validateProfilePhone(profile?.phone) === null
        ? profile?.phone
        : (existing.contact_phone ?? "");
    if (validateProfileName(name) || validateProfilePhone(phone))
      throw new Error(
        "연락처가 없어 입금 보고를 할 수 없어요. 마이페이지에서 연락처를 저장한 뒤 다시 시도해주세요.",
      );
  }
  // The database locks the same booking row as cancellation. An old direct-table
  // write implementation is deliberately not retained as an alternate API.
  const { data: rows, error } = await supabase.rpc("report_booking_deposit", {
    _booking_id: data.bookingId,
    _depositor_name: data.depositorName,
    _memo: data.memo ?? undefined,
  });
  if (error) throw new Error(`입금 보고 저장 실패: ${error.message}`);
  const row = dataRow(Array.isArray(rows) ? (rows.length === 1 ? rows[0] : null) : rows);
  const timestamp = (value: unknown): value is string =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
  const pending =
    row?.status === "pending_payment" &&
    row.payment_status === "unpaid" &&
    row.paid_at === null &&
    timestamp(row.deposit_reported_at);
  const verified =
    row?.already_reported === true &&
    row.payment_status === "paid" &&
    (row.status === "confirmed" || row.status === "completed") &&
    timestamp(row.paid_at) &&
    (row.deposit_reported_at === null || timestamp(row.deposit_reported_at));
  if (
    !row ||
    row.id !== data.bookingId ||
    typeof row.already_reported !== "boolean" ||
    (!pending && !verified)
  ) {
    throw new Error(
      "입금 보고 결과를 확인하지 못했어요. 다시 이체하지 말고 예약 내역을 확인해주세요.",
    );
  }
  return {
    ok: true,
    bookingId: data.bookingId,
    status: String(row.status),
    paidAt: typeof row.paid_at === "string" ? row.paid_at : null,
    reportedAt: typeof row.deposit_reported_at === "string" ? row.deposit_reported_at : null,
    depositorName: typeof row.depositor_name === "string" ? row.depositor_name : data.depositorName,
    alreadyReported: row.already_reported,
  };
}
export const reportPaymentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(parseInput)
  .handler(({ data, context }) =>
    runReportPayment({ supabase: context.supabase, userId: context.userId }, data),
  );
export const __testables = { parseInput };
