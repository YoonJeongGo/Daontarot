import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";

type AuditRow = {
  id: string;
  key: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  changed_by: string | null;
  changed_at: string;
};

const KEY_LABELS: Record<string, string> = {
  booking_blocking_statuses: "슬롯 점유 상태",
  consultation_priority_policy: "상담 우선순위 정책",
};

/**
 * 관리자에게 app_settings 변경 감사 이벤트를 실시간 토스트로 알린다.
 * RLS 로 관리자 세션만 실제 이벤트를 수신한다.
 */
export function useAppSettingsAuditToast(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const channel = supabase
      .channel("app_settings_audit_admin_toast")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "app_settings_audit" },
        (payload) => {
          const row = payload.new as AuditRow;
          const label = KEY_LABELS[row.key] ?? row.key;
          const op =
            row.operation === "DELETE" ? "삭제" : row.operation === "INSERT" ? "생성" : "변경";
          toast(`운영 설정 ${op}: ${label}`, {
            id: `app-settings-audit:${row.id}`,
            description: `변경 시각 ${new Date(row.changed_at).toLocaleString("ko-KR")}`,
          });
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [enabled]);
}
