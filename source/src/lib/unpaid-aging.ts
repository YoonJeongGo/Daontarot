export type AgingRow = {
  id: string;
  booking_date: string;
  booking_time: string;
  price: number;
  status: string;
  payment_status: string;
  created_at: string;
  payment_due_at: string | null;
  paid_at: string | null;
  auto_cancelled_at: string | null;
  cancel_reason: string | null;
  depositor_name: string | null;
  tarotist_name: string | null;
  hours_to_resolution: number | null;
};

const BUCKETS = [
  { label: "6시간 이내", max: 6 },
  { label: "6~12시간", max: 12 },
  { label: "12~24시간", max: 24 },
  { label: "24~48시간", max: 48 },
  { label: "48시간 초과", max: Infinity },
] as const;

type Outcome = "paid" | "overdue" | "waiting";

export function outcomeOf(r: AgingRow): Outcome {
  if (r.payment_status === "paid") return "paid";
  const due = r.payment_due_at ? new Date(r.payment_due_at).getTime() : null;
  if (r.auto_cancelled_at || r.status === "cancelled" || (due !== null && due < Date.now())) {
    return "overdue";
  }
  return "waiting";
}

export function buildAgingBuckets(rows: AgingRow[]) {
  return BUCKETS.map((b, i) => {
    const min = i === 0 ? 0 : BUCKETS[i - 1].max;
    const inBucket = rows.filter((r) => {
      const h = Number(r.hours_to_resolution ?? 0);
      return h >= min && h < b.max;
    });
    return {
      label: b.label,
      입금완료: inBucket.filter((r) => outcomeOf(r) === "paid").length,
      기한경과: inBucket.filter((r) => outcomeOf(r) === "overdue").length,
      대기중: inBucket.filter((r) => outcomeOf(r) === "waiting").length,
    };
  });
}
