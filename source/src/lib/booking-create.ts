import { z } from "zod";
import { isValidDateKey } from "./booking-slots";
import { BOOKING_DURATION_MIN, BOOKING_MAX_AMOUNT, bookingPartySizeSchema } from "./booking-price";
import { validateProfilePhone } from "./profile-validation";

const uuid = z.string().uuid();
const date = z.string().refine(isValidDateKey);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const amount = z.number().int().positive().max(BOOKING_MAX_AMOUNT);
const nullableText = z
  .string()
  .trim()
  .transform((value) => value || null)
  .nullable();
const inputSchema = z
  .object({
    actorId: uuid,
    counselorId: uuid,
    optionId: uuid.optional(),
    date,
    time,
    partySize: bookingPartySizeSchema,
    durationMin: z.literal(BOOKING_DURATION_MIN).default(BOOKING_DURATION_MIN),
    quotedPrice: amount,
    memo: nullableText.refine((value) => value === null || value.length <= 1000).optional(),
    contactPhone: nullableText
      .refine((value) => value === null || validateProfilePhone(value) === null)
      .optional(),
  })
  .strict();

export type BookingAttemptInput = z.input<typeof inputSchema>;
export type BookingAttempt = Readonly<
  z.output<typeof inputSchema> & {
    bookingId: string;
    memo: string | null;
    contactPhone: string | null;
  }
>;
const issued = new WeakSet<BookingAttempt>();
const submitted = new WeakSet<BookingAttempt>();
const inFlight = new WeakMap<BookingAttempt, Promise<BookingCreateOutcome>>();

/** A memory-only attempt, scoped to the caller's mounted form. UUID uniqueness
 * prevents two rows for this attempt; this is not a server idempotency ledger.
 * Never replace an uncertain attempt with a new UUID or a changed payload. */
export function createBookingAttempt(input: BookingAttemptInput): BookingAttempt {
  const value = inputSchema.parse(input);
  const attempt = Object.freeze({
    ...value,
    bookingId: crypto.randomUUID(),
    memo: value.memo ?? null,
    contactPhone: value.contactPhone ?? null,
  });
  issued.add(attempt);
  return attempt;
}

export const bookingCreateProjection =
  "id,user_id,tarotist_id,booking_date,booking_time,duration_min,party_size,price,status,payment_status,payment_environment,memo,contact_phone";
function attemptProjection(attempt: BookingAttempt) {
  return attempt.optionId
    ? bookingCreateProjection + ",booking_option_id"
    : bookingCreateProjection;
}
const rowSchema = z
  .object({
    id: uuid,
    user_id: uuid,
    tarotist_id: uuid,
    booking_option_id: uuid.nullable().optional(),
    booking_date: date,
    booking_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/),
    duration_min: z.literal(BOOKING_DURATION_MIN),
    party_size: bookingPartySizeSchema,
    price: amount,
    status: z.enum(["pending_payment", "confirmed", "completed", "cancelled"]),
    payment_status: z.enum(["unpaid", "paid", "refunded"]),
    payment_environment: z.literal("live"),
    memo: z.string().nullable(),
    contact_phone: z.string().nullable(),
  })
  .strict();
export type CreatedBooking = z.output<typeof rowSchema>;
type RejectReason =
  | "invalid"
  | "authentication"
  | "forbidden"
  | "restricted"
  | "unavailable"
  | "option";
export type BookingCreateOutcome =
  | { kind: "created" | "existing"; booking: CreatedBooking; priceChanged: boolean }
  | { kind: "rejected"; reason: RejectReason; message: string }
  | { kind: "unknown"; reason: "not_found" | "read_failed" | "write_unconfirmed"; message: string }
  | { kind: "mismatch"; message: string };

type QueryResult = { data: unknown; error: unknown };
type ReadQuery = {
  eq(column: "id" | "user_id", value: string): ReadQuery;
  maybeSingle(): PromiseLike<QueryResult>;
};
type CallerClient = {
  from(table: "bookings"): {
    select(columns: string): ReadQuery;
    insert(value: Record<string, unknown>): {
      select(columns: string): { single(): PromiseLike<QueryResult> };
    };
  };
};
const notices = {
  invalid: "예약 인원과 시간을 확인해 주세요.",
  option: "예약 옵션이 변경됐습니다. 현재 상담 인원을 확인해 주세요.",
  authentication: "다시 로그인해 주세요.",
  forbidden: "예약을 접수할 권한이 없습니다.",
  restricted: "이 상담사에게 신규 예약을 할 수 없습니다. 문의 안내를 확인해주세요.",
  unavailable: "선택한 시간을 다시 확인해주세요.",
  unknown: "예약 접수 결과를 확인하지 못했어요. 같은 예약의 저장 상태를 확인해 주세요.",
  mismatch: "저장된 예약 정보가 현재 요청과 달라요. 예약 내역을 확인해 주세요.",
};
const reject = (reason: RejectReason): BookingCreateOutcome => ({
  kind: "rejected",
  reason,
  message: notices[reason],
});
const unknown = (
  reason: "not_found" | "read_failed" | "write_unconfirmed",
): BookingCreateOutcome => ({ kind: "unknown", reason, message: notices.unknown });
const mismatch = (): BookingCreateOutcome => ({ kind: "mismatch", message: notices.mismatch });

function validActor(attempt: BookingAttempt, actor: string | null | undefined) {
  return issued.has(attempt) && uuid.safeParse(actor).success && actor === attempt.actorId;
}
function resultRow(
  data: unknown,
  attempt: BookingAttempt,
  kind: "created" | "existing",
): BookingCreateOutcome {
  const parsed = rowSchema.safeParse(data);
  if (!parsed.success) return unknown("read_failed");
  const row = parsed.data;
  if (
    row.id !== attempt.bookingId ||
    row.user_id !== attempt.actorId ||
    row.tarotist_id !== attempt.counselorId ||
    (row.booking_option_id ?? undefined) !== attempt.optionId ||
    row.booking_date !== attempt.date ||
    row.booking_time.slice(0, 5) !== attempt.time ||
    row.duration_min !== attempt.durationMin ||
    row.party_size !== attempt.partySize ||
    row.memo !== attempt.memo ||
    row.contact_phone !== attempt.contactPhone
  )
    return mismatch();
  if (kind === "created" && (row.status !== "pending_payment" || row.payment_status !== "unpaid"))
    return mismatch();
  return { kind, booking: row, priceChanged: row.price !== attempt.quotedPrice };
}

// Only reviewed PostgreSQL/PostgREST rejections establish that this statement
// rolled back. Arbitrary transport text/status is never a known business denial.
function knownRejection(error: unknown): RejectReason | null {
  if (!error || typeof error !== "object") return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (["PGRST301", "PGRST302", "PGRST303"].includes(String(code))) return "authentication";
  if (code === "23514" && message === "Booking option unavailable") return "option";
  if (code === "42501")
    return message === "이 상담사에게 신규 예약을 할 수 없습니다. 문의 경로를 확인해주세요."
      ? "restricted"
      : "forbidden";
  if (["23514", "23502", "23503", "22P02", "22003", "22007", "22008"].includes(String(code)))
    return "invalid";
  if (code === "23P01") return "unavailable";
  if (code === "P0001") {
    if (
      ["Invalid booking date, time or duration", "Unknown tarotist for booking"].includes(
        String(message),
      )
    )
      return "invalid";
    if (
      [
        "Cannot book a slot in the past",
        "This tarotist is not available",
        "Selected time is outside active availability",
        "Selected time slot is no longer available",
      ].includes(String(message))
    )
      return "unavailable";
    if (
      [
        "Only the booking owner can change this booking",
        "Protected booking fields require an authorized RPC",
        "Sandbox payment fields require verified backend",
      ].includes(String(message))
    )
      return "forbidden";
  }
  return null;
}

export async function queryBookingAttempt(
  client: unknown,
  attempt: BookingAttempt,
  currentActorId: string | null | undefined,
): Promise<BookingCreateOutcome> {
  if (!validActor(attempt, currentActorId)) return reject("authentication");
  try {
    const result = await (client as CallerClient)
      .from("bookings")
      .select(attemptProjection(attempt))
      .eq("id", attempt.bookingId)
      .eq("user_id", attempt.actorId)
      .maybeSingle();
    if (!result || result instanceof Response || result.error || result.data === undefined)
      return unknown("read_failed");
    if (result.data === null) return unknown("not_found");
    return resultRow(result.data, attempt, "existing");
  } catch {
    return unknown("read_failed");
  }
}

async function writeAttempt(
  client: unknown,
  attempt: BookingAttempt,
  currentActorId: string,
  uncertainPrior: boolean,
): Promise<BookingCreateOutcome> {
  let error: unknown;
  try {
    const result = await (client as CallerClient)
      .from("bookings")
      .insert({
        id: attempt.bookingId,
        user_id: attempt.actorId,
        tarotist_id: attempt.counselorId,
        ...(attempt.optionId ? { booking_option_id: attempt.optionId } : {}),
        booking_date: attempt.date,
        booking_time: attempt.time,
        duration_min: attempt.durationMin,
        party_size: attempt.partySize,
        price: attempt.quotedPrice,
        memo: attempt.memo,
        contact_phone: attempt.contactPhone,
        status: "pending_payment",
        payment_method: "bank_transfer",
      })
      .select(attemptProjection(attempt))
      .single();
    if (result && !(result instanceof Response) && !result.error && result.data) {
      const outcome = resultRow(result.data, attempt, "created");
      if (outcome.kind !== "unknown") return outcome;
    }
    error = result && !(result instanceof Response) ? result.error : null;
  } catch (cause) {
    error = cause;
  }
  const denial = knownRejection(error);
  if (denial && !uncertainPrior) return reject(denial);
  const found = await queryBookingAttempt(client, attempt, currentActorId);
  if (found.kind === "existing" || found.kind === "mismatch") return found;
  // Even a later rejected INSERT cannot prove that an earlier lost request did
  // not commit. Keep its frozen identity rather than allowing a new reservation.
  return unknown("write_unconfirmed");
}

async function runAttempt(
  client: unknown,
  attempt: BookingAttempt,
  currentActorId: string | null | undefined,
  retry: boolean,
): Promise<BookingCreateOutcome> {
  if (!validActor(attempt, currentActorId)) return reject("authentication");
  const pending = inFlight.get(attempt);
  if (pending) return pending;
  const wasSubmitted = retry || submitted.has(attempt);
  const operation = (async () => {
    if (wasSubmitted) {
      const existing = await queryBookingAttempt(client, attempt, currentActorId);
      if (existing.kind !== "unknown" || existing.reason !== "not_found") return existing;
    }
    submitted.add(attempt);
    return writeAttempt(client, attempt, currentActorId!, wasSubmitted);
  })();
  inFlight.set(attempt, operation);
  try {
    return await operation;
  } finally {
    inFlight.delete(attempt);
  }
}

/** Current caller client only. Never pass a service-role client. */
export function submitBookingAttempt(
  client: unknown,
  attempt: BookingAttempt,
  currentActorId: string | null | undefined,
) {
  return runAttempt(client, attempt, currentActorId, false);
}
export function retryBookingAttempt(
  client: unknown,
  attempt: BookingAttempt,
  currentActorId: string | null | undefined,
) {
  return runAttempt(client, attempt, currentActorId, true);
}
