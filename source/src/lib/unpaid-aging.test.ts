import { describe, expect, it, vi } from "vitest";
import { buildAgingBuckets, outcomeOf, type AgingRow } from "./unpaid-aging";

const row: AgingRow = {
  id: "a",
  booking_date: "2027-01-03",
  booking_time: "11:00:00",
  price: 50000,
  status: "pending_payment",
  payment_status: "unpaid",
  created_at: "2027-01-01T00:00:00Z",
  payment_due_at: null,
  paid_at: null,
  auto_cancelled_at: null,
  cancel_reason: null,
  depositor_name: null,
  tarotist_name: null,
  hours_to_resolution: null,
};
describe("admin deposit aging", () => {
  it("counts each request once at the existing 6, 12, 24 and 48 hour cutoffs", () => {
    const buckets = buildAgingBuckets(
      [null, 5.99, 6, 12, 24, 48].map((hours_to_resolution) => ({ ...row, hours_to_resolution })),
    );
    expect(buckets.map((bucket) => bucket.대기중)).toEqual([2, 1, 1, 1, 1]);
  });
  it("keeps a paid record out of the overdue queue and respects the exact due time", () => {
    const now = "2027-01-01T10:00:00Z";
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    try {
      expect(outcomeOf({ ...row, payment_due_at: now })).toBe("waiting");
      expect(outcomeOf({ ...row, payment_due_at: "2027-01-01T09:59:59Z" })).toBe("overdue");
      expect(outcomeOf({ ...row, auto_cancelled_at: now })).toBe("overdue");
      expect(outcomeOf({ ...row, status: "cancelled", payment_status: "paid" })).toBe("paid");
    } finally {
      clock.mockRestore();
    }
  });
});
