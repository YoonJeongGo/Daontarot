import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { reportPaymentFn } from "@/lib/report-payment.functions";
import { toast } from "@/lib/toast-dedupe";

export type MyBooking = {
  id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  duration_min: number;
  price: number;
  status: string;
  paid_at: string | null;
  tarotist_id: string;
  payment_status: string;
  refund_amount: number | null;
  refunded_at: string | null;
};

type MyBookingList = { status: "loading" | "error" } | { status: "ready"; rows: MyBooking[] };

export const myBookingFields =
  "id, booking_date, booking_time, party_size, duration_min, price, status, paid_at, tarotist_id, payment_status, refund_amount, refunded_at" as const;

export function useMyBookings(userId: string | undefined) {
  const [mine, setMine] = useState<MyBookingList>({ status: "loading" });
  const [busyId, setBusyId] = useState<string | null>(null);
  const active = useRef(false);
  const mineRequest = useRef(0);
  const callReport = useServerFn(reportPaymentFn);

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

  const reportOne = async (id: string, depositor: string) => {
    if (depositor.trim().length < 1) {
      toast.error("입금자명을 입력해주세요");
      return;
    }
    setBusyId(id);
    try {
      await callReport({ data: { bookingId: id, depositorName: depositor.trim() } });
      if (!active.current) return;
      toast.success("입금 보고가 접수됐어요");
      await loadMine();
    } catch (e) {
      if (!active.current) return;
      toast.error(e instanceof Error ? e.message : "입금 보고에 실패했어요");
    } finally {
      if (active.current) setBusyId(null);
    }
  };

  return { mine, loadMine, updateBooking, busyId, reportOne };
}
