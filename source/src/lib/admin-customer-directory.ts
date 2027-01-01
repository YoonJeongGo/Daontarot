import type { Tables } from "@/integrations/supabase/types";
import { toPaymentStatus } from "@/lib/payment-status";

type BookingRow = Pick<
  Tables<"bookings">,
  | "id"
  | "user_id"
  | "booking_date"
  | "booking_time"
  | "party_size"
  | "duration_min"
  | "price"
  | "status"
  | "payment_status"
  | "depositor_name"
  | "contact_phone"
  | "payment_due_at"
  | "auto_cancelled_at"
  | "created_at"
>;

type ProfileRow = Pick<Tables<"profiles">, "user_id" | "display_name" | "nickname" | "phone">;

export type CustomerRecords = { bookings: BookingRow[]; profiles: ProfileRow[] };

type Customer = {
  userId: string;
  name: string;
  phone: string | null;
  bookings: BookingRow[];
  total: number;
  unpaid: number;
  lastDate: string | null;
};

export type PayFilter = "all" | "unpaid" | "pending" | "paid" | "refunded";

function matchesPayFilter(b: BookingRow, f: PayFilter) {
  const ps = toPaymentStatus(b.payment_status);
  if (f === "all") return true;
  if (f === "unpaid") return ps === "unpaid" && b.status !== "cancelled";
  if (f === "pending") return ps === "unpaid" && b.status === "pending_payment";
  if (f === "paid") return ps === "paid";
  return ps === "refunded";
}

export function groupCustomers(
  { bookings, profiles }: CustomerRecords,
  payFilter: PayFilter,
): Customer[] {
  const byUser = new Map<string, BookingRow[]>();
  for (const b of bookings) {
    if (!matchesPayFilter(b, payFilter)) continue;
    const list = byUser.get(b.user_id) ?? [];
    list.push(b);
    byUser.set(b.user_id, list);
  }
  const profileMap = new Map(profiles.map((p) => [p.user_id, p]));
  // 결제 상태 필터가 걸린 동안에는 해당 예약이 있는 예약자만 남긴다.
  const ids =
    payFilter === "all"
      ? new Set<string>([...byUser.keys(), ...profileMap.keys()])
      : new Set<string>(byUser.keys());
  const out: Customer[] = [];
  for (const id of ids) {
    const list = (byUser.get(id) ?? []).sort((a, b) => (a.booking_date < b.booking_date ? 1 : -1));
    const p = profileMap.get(id);
    out.push({
      userId: id,
      name: p?.display_name || p?.nickname || "이름 미등록",
      phone: list.find((b) => b.contact_phone)?.contact_phone ?? p?.phone ?? null,
      bookings: list,
      total: list.reduce((s, b) => s + b.price, 0),
      unpaid: list.filter(
        (b) => toPaymentStatus(b.payment_status) === "unpaid" && b.status !== "cancelled",
      ).length,
      lastDate: list[0]?.booking_date ?? null,
    });
  }
  return out.sort((a, b) => ((a.lastDate ?? "") < (b.lastDate ?? "") ? 1 : -1));
}
