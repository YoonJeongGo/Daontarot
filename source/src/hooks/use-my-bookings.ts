import { useCallback, useEffect, useRef, useState } from "react";
import { loadMyBookings, type MyBooking } from "@/lib/customer-bookings";
export { myBookingFields, type MyBooking } from "@/lib/customer-bookings";

type MyBookingList = { status: "loading" | "error" } | { status: "ready"; rows: MyBooking[] };

export function useMyBookings(userId: string | undefined) {
  const [mine, setMine] = useState<MyBookingList>({ status: "loading" });
  const active = useRef(false);
  const mineRequest = useRef(0);

  const loadMine = useCallback(async () => {
    if (!userId || !active.current) return;
    const request = ++mineRequest.current;
    setMine({ status: "loading" });
    try {
      const { data, error } = await loadMyBookings(userId);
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
