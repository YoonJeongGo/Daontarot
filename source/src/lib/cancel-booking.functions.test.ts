import { describe, expect, it, vi } from "vitest";
import { runCancelBooking } from "./cancel-booking.functions";

const id = "22222222-2222-4222-8222-222222222222";
const userId = "11111111-1111-4111-8111-111111111111";
const row = {
  id,
  user_id: userId,
  status: "cancelled",
  cancelled_at: "2026-01-01T00:00:00Z",
  refund_amount: 60000,
  refund_policy_applied: "full",
  hours_until_start: -2,
  already_cancelled: true,
  paid_at: "2025-12-30T00:00:00Z",
  price: 60000,
  booking_date: "2026-01-02",
  booking_time: "10:00",
};

function client(
  result: unknown,
  existing = { ...row, status: "confirmed", booking_date: "2099-01-02" },
) {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ["select", "eq", "neq", "update"]) chain[method] = vi.fn(() => chain);
  chain.maybeSingle = vi
    .fn()
    .mockResolvedValueOnce({ data: existing, error: null })
    .mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValue({ data: existing, error: null });
  return {
    from: vi.fn(() => chain),
    rpc: vi.fn().mockResolvedValue({ data: result, error: null }),
  };
}

describe("authenticated atomic cancellation contract", () => {
  it("checks the account at submission before changing any booking", async () => {
    const supabase = client([row]);
    await expect(
      runCancelBooking({ supabase, userId }, { bookingId: id, expectedActorId: id }),
    ).rejects.toThrow(/계정이 변경/);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
  it("recognizes a service cancellation awaiting provider review without reporting a transfer", async () => {
    const supabase = client([
      { ...row, refund_amount: 0, refund_policy_applied: "provider_review" },
    ]);
    await expect(
      runCancelBooking({ supabase, userId }, { bookingId: id, expectedActorId: userId }),
    ).resolves.toMatchObject({
      bookingId: id,
      status: "cancelled",
      refundPolicy: "provider_review",
      refundAmount: 0,
    });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });
  it("does not invent cancellation success when the write returned no row", async () => {
    const supabase = client(null);
    await expect(runCancelBooking({ supabase, userId }, { bookingId: id })).rejects.toThrow(
      /취소.*확인/,
    );
  });
  it("does not accept a non-cancelled final state", async () => {
    const supabase = client([{ ...row, status: "confirmed" }]);
    await expect(runCancelBooking({ supabase, userId }, { bookingId: id })).rejects.toThrow(
      /취소.*확인/,
    );
  });
  it("returns the original already-cancelled result even after the cutoff has passed", async () => {
    const supabase = client([row], row);
    const result = await runCancelBooking({ supabase, userId }, { bookingId: id });
    expect(result).toMatchObject({
      status: "cancelled",
      refundAmount: 60000,
      cancelledAt: row.cancelled_at,
      alreadyCancelled: true,
    });
    expect(supabase.rpc).toHaveBeenCalledWith("cancel_booking", { _booking_id: id });
    expect(supabase.from).not.toHaveBeenCalled();
  });
  it("preserves database refusal instead of retrying a direct table update", async () => {
    const supabase = client(null);
    supabase.rpc.mockResolvedValue({
      data: null,
      error: { message: "본인 예약만 취소할 수 있습니다" },
    });
    await expect(runCancelBooking({ supabase, userId }, { bookingId: id })).rejects.toThrow(
      /본인 예약/,
    );
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
