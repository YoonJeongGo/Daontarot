import { useEffect } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";

type NotificationRow = {
  id: string;
  title: string;
  body: string | null;
  type: string;
  booking_id: string | null;
};

/**
 * 관리자/운영자 화면에서 예약 접수·입금 대기 알림을 실시간 토스트로 띄운다.
 * 알림 행은 트리거가 관리자 계정에 직접 생성하므로 본인 알림만 구독하면 된다.
 */
export function OpsBookingAlerts() {
  const { user } = useAuth();
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    let active = true;
    const visibleToasts = new Set<string>();
    const channel = supabase
      .channel(`ops-booking-alerts:${userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (!active) return;
          const row = payload.new as NotificationRow;
          if (row.type !== "ops_booking") return;
          visibleToasts.add(`ops-booking-${row.id}`);
          toast(row.title, {
            id: `ops-booking-${row.id}`,
            description: row.body ?? undefined,
            duration: 10_000,
            action: row.booking_id
              ? {
                  label: "예약 보기",
                  onClick: () => {
                    if (!active) return;
                    window.location.assign(`/booking/${row.booking_id}`);
                  },
                }
              : undefined,
          });
        },
      )
      .subscribe();
    return () => {
      active = false;
      for (const id of visibleToasts) toast.dismiss(id);
      supabase.removeChannel(channel);
    };
  }, [userId]);

  return null;
}
