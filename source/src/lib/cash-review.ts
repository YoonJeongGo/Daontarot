import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { DatabaseResult } from "./booking-contracts";
import { transferReference } from "./bank-statement";

async function request(
  name: "cash_review_queue" | "review_cash_booking",
  parameters: Record<string, unknown>,
) {
  const api = supabase as unknown as {
    rpc: (
      name: string,
      parameters: Record<string, unknown>,
    ) => PromiseLike<DatabaseResult> & {
      abortSignal?: (s: AbortSignal) => PromiseLike<DatabaseResult>;
    };
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const builder = api.rpc(name, parameters);
    return await (builder.abortSignal?.(controller.signal) ?? builder);
  } finally {
    clearTimeout(timer);
  }
}

const row = z.object({
  note: z.string().nullish(),
  id: z.string().uuid(),
  teacher: z.string(),
  depositor: z.string().nullable(),
  instant: z.boolean(),
  reportedAt: z.string().nullable(),
  price: z.number().int().positive(),
  flagged: z.boolean(),
  slot: z.string(),
  claimedAt: z.string().nullable(),
  mine: z.boolean(),
  receiptHint: z.string().nullable(),
  payoutHint: z.string().nullable(),
  refundedAt: z.string().nullable(),
  step: z.enum(["verify", "return", "claim", "payout", "done", "reconcile"]),
});
export type Case = z.infer<typeof row>;
export type Task = Exclude<Case["step"], "done"> | "flag";
const result = z.object({ actorId: z.string(), items: z.array(row) });

export async function loadCashQueue(actor: string) {
  const { data, error } = await request("cash_review_queue", { _actor: actor });
  if (error) throw error;
  const v = result.parse(data);
  if (v.actorId !== actor) throw Error();
  return v.items;
}

type ReviewInput = {
  task: Task;
  booking: Pick<Case, "id" | "price">;
  ack: boolean;
  candidate?: string;
  reference: string;
  amount: string;
};

export function reviewEvidence({
  task,
  booking: b,
  ack,
  candidate,
  reference,
  amount,
}: ReviewInput) {
  const proof = task !== "claim" && task !== "flag";
  const referenceMismatch = candidate && candidate !== reference.trim().toUpperCase();
  const valid =
    ack &&
    !referenceMismatch &&
    (!proof ||
      (transferReference.test(reference.trim().toUpperCase()) && amount === String(b.price)));
  return { valid, proof, referenceMismatch };
}

// A lost response is ambiguous. Only these input errors permit an immediate retry.
export function canCorrectEvidence(code: string) {
  return code === "DUPLICATE_REFERENCE" || code === "CHECK_EVIDENCE";
}

export async function recordCashReview(actor: string, input: ReviewInput) {
  const { valid, proof } = reviewEvidence(input);
  if (!valid) throw new Error("CHECK_EVIDENCE");
  const { booking: b, task, reference } = input;
  const { data, error } = await request("review_cash_booking", {
    _actor: actor,
    _booking: b.id,
    _action: task,
    _amount: b.price,
    _reference: proof ? reference.trim() : "",
    _acknowledge: true,
  });
  if (error) throw error;
  const v = z
    .object({
      bookingId: z.literal(b.id),
      actorId: z.literal(actor),
      action: z.literal(task),
      duplicate: z.boolean(),
    })
    .parse(data);
  return v;
}
