import { useEffect, useRef, useState } from "react";
import { safeActionError } from "@/lib/action-error";
import {
  cancelAdminBooking,
  decideAdminReschedule,
  listAdminBookings,
  type AdminBooking,
} from "@/lib/admin-booking-data";
import { toast } from "@/lib/toast-dedupe";

function notifyNewRescheduleRequests(userId: string, bookings: AdminBooking[]) {
  try {
    const storageKey = `admin-reschedule-seen:${userId}`;
    const seen: Record<string, string> = JSON.parse(localStorage.getItem(storageKey) || "{}");
    const next = { ...seen };
    const newPending = bookings.filter(
      (b) =>
        b.reschedule_status === "pending" &&
        b.reschedule_requested_at &&
        seen[b.id] !== b.reschedule_requested_at,
    );
    if (newPending.length > 0) {
      toast(`새로운 예약 변경 요청 ${newPending.length}건이 접수되었어요`);
    }
    for (const b of bookings) {
      if (b.reschedule_status === "pending" && b.reschedule_requested_at) {
        next[b.id] = b.reschedule_requested_at;
      } else if (!b.reschedule_status) {
        delete next[b.id];
      }
    }
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function useAdminBookings(userId: string | undefined) {
  const [bookings, setBookings] = useState<AdminBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [cashRevision, setCashRevision] = useState(0);

  const refreshCash = () => setCashRevision((n) => n + 1);
  const active = useRef(false);
  useEffect(() => {
    if (!userId) return;
    active.current = true;
    const controller = new AbortController();
    const load = async () => {
      const rows = await listAdminBookings(controller.signal);
      if (controller.signal.aborted) return;
      if (rows) {
        setBookings(rows);
        notifyNewRescheduleRequests(userId, rows);
      }
      setLoading(false);
    };
    void load();
    return () => {
      controller.abort();
      active.current = false;
    };
  }, [userId, cashRevision]);

  const cancelBooking = async (id: string) => {
    if (!userId) return;
    setActingId(id);
    try {
      await cancelAdminBooking(userId, id);
      if (!active.current) return;
      refreshCash();
      setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, status: "cancelled" } : b)));
      toast.success("취소 처리되었습니다. 환불 정보 기록은 실제 송금과 별도입니다.");
    } catch (error) {
      if (!active.current) return;
      toast.error(
        safeActionError(error, "예약을 취소하지 못했습니다. 예약 내역을 다시 확인해 주세요."),
      );
    } finally {
      setActingId(null);
    }
  };

  // 사용자가 보낸 예약 변경 요청을 승인합니다.
  const applyRescheduleDecision = async (id: string, approve: boolean) => {
    if (!userId) return;
    setActingId(id);
    try {
      const saved = await decideAdminReschedule(id, approve);
      if (!active.current) return;
      setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...saved } : b)));
      toast.success(approve ? "변경 요청을 승인했습니다" : "변경 요청을 반려했습니다");
    } catch (error) {
      if (!active.current) return;
      toast.error(safeActionError(error, "예약 변경을 처리하지 못했습니다."));
    } finally {
      setActingId(null);
    }
  };

  return {
    bookings,
    loading,
    actingId,
    cashRevision,
    refreshCash,
    cancelBooking,
    applyRescheduleDecision,
  };
}
