import { beforeEach, expect, it, vi } from "vitest";
import { canCorrectEvidence, loadCashQueue, recordCashReview, reviewEvidence } from "./cash-review";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
const booking = { id: "one", price: 35000 };
const input = {
  booking,
  task: "payout",
  ack: true,
  amount: "35000",
  reference: " BANK-1234 ",
} as const;
beforeEach(() => {
  rpc.mockReset();
});

it("rejects mismatched evidence before sending a payout record", async () => {
  for (const change of [
    { ack: false },
    { amount: "3500" },
    { reference: "?" },
    { candidate: "BANK-9999" },
  ]) {
    const invalid = { ...input, ...change };
    expect(reviewEvidence(invalid).valid).toBe(false);
    await expect(recordCashReview("admin", invalid)).rejects.toThrow("CHECK_EVIDENCE");
  }
  expect(rpc).not.toHaveBeenCalled();
});

it("binds the response to the same operator, booking and action", async () => {
  const expected = { bookingId: "one", actorId: "admin", action: "payout", duplicate: false };
  for (const change of [{ actorId: "other" }, { bookingId: "other" }, { action: "claim" }]) {
    rpc.mockResolvedValueOnce({ data: { ...expected, ...change }, error: null });
    await expect(recordCashReview("admin", input)).rejects.toThrow();
  }
  rpc.mockResolvedValueOnce({ data: { ...expected, duplicate: true }, error: null });
  await expect(recordCashReview("admin", input)).resolves.toMatchObject({ duplicate: true });
  expect(rpc).toHaveBeenLastCalledWith("review_cash_booking", {
    _actor: "admin",
    _booking: "one",
    _action: "payout",
    _amount: 35000,
    _reference: "BANK-1234",
    _acknowledge: true,
  });
});

it("claiming a refund cannot submit a transfer reference", async () => {
  rpc.mockResolvedValueOnce({
    data: { bookingId: "one", actorId: "admin", action: "claim", duplicate: false },
    error: null,
  });
  await recordCashReview("admin", { ...input, task: "claim", amount: "" });
  expect(rpc).toHaveBeenCalledWith(
    "review_cash_booking",
    expect.objectContaining({ _reference: "" }),
  );
});

it("rejects another operator's queue and requires a reload after an uncertain outcome", async () => {
  rpc.mockResolvedValueOnce({ data: { actorId: "other", items: [] }, error: null });
  await expect(loadCashQueue("admin")).rejects.toThrow();
  expect(canCorrectEvidence("TIMEOUT")).toBe(false);
  expect(canCorrectEvidence("ALREADY_CLAIMED")).toBe(false);
  expect(canCorrectEvidence("DUPLICATE_REFERENCE")).toBe(true);
  expect(canCorrectEvidence("CHECK_EVIDENCE")).toBe(true);
});

it("aborts a pending queue lookup after 15 seconds", async () => {
  vi.useFakeTimers();
  try {
    rpc.mockReturnValueOnce({
      abortSignal: (signal: AbortSignal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    const result = expect(loadCashQueue("admin")).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(15000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
