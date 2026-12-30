import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export type MyBooking = {
  is_instant?: boolean;
  id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  price: number;
  status: string;
  payment_route?: string;
  confirmation_basis?: string;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  paid_at: string | null;
  tarotist_id: string;
  payment_status: string;
  refund_amount: number | null;
  refunded_at: string | null;
};

type MyBookingList = { status: "loading" | "error" } | { status: "ready"; rows: MyBooking[] };

export const myBookingFields =
  "id, is_instant, booking_date, booking_time, party_size, duration_min, price, status, paid_at, payment_route, confirmation_basis, deposit_reported_at, deposit_flagged_at, tarotist_id, payment_status, refund_amount, refunded_at" as const;

export function useMyBookings(userId: string | undefined) {
  const [mine, setMine] = useState<MyBookingList>({ status: "loading" });
  const active = useRef(false);
  const mineRequest = useRef(0);

  const loadMine = useCallback(async () => {
    if (!userId || !active.current) return;
    const request = ++mineRequest.current;
    setMine({ status: "loading" });
    try {
      const { data, error } = await supabase
        .from("bookings")
        .select(myBookingFields)
        .filter("payment_environment", "eq", "live")
        .eq("user_id", userId)
        .order("booking_date", { ascending: false })
        .limit(50);
      if (error || !Array.isArray(data)) throw new Error("Bookings unavailable");
      if (active.current && request === mineRequest.current)
        setMine({ status: "ready", rows: data });
    } catch {
      if (active.current && request === mineRequest.current) setMine({ status: "error" });
    }
  }, [userId]);

  useEffect(() => {
    active.current = true;
    void loadMine();
    return () => {
      active.current = false;
      mineRequest.current += 1;
    };
  }, [loadMine]);

  function updateBooking(id: string, update: (row: MyBooking) => MyBooking) {
    setMine((list) =>
      list.status === "ready"
        ? { ...list, rows: list.rows.map((row) => (row.id === id ? update(row) : row)) }
        : list,
    );
  }

  return { mine, loadMine, updateBooking };
}
