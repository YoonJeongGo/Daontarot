import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ChevronRight, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";

type Row = {
  id: string;
  event_type: string;
  status: string;
  failure_stage: string | null;
  error_code: string | null;
  error_message: string | null;
  response_status: number | null;
  created_at: string;
};

/** 관리자 대시보드용: 최근 결제 웹훅 실패 요약 카드 */
export function WebhookFailuresCard() {
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data } = await supabase
        .from("payment_webhook_events")
        .select(
          "id,event_type,status,failure_stage,error_code,error_message,response_status,created_at",
        )
        .in("status", ["failed", "rejected"])
        .order("created_at", { ascending: false })
        .limit(5);
      if (alive) setRows((data ?? []) as Row[]);
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm p-4 mb-6">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-destructive" />
          최근 결제 웹훅 실패
          {rows && rows.length > 0 && (
            <Badge
              variant="outline"
              className="bg-destructive/15 text-destructive border-destructive/30"
            >
              {rows.length}
            </Badge>
          )}
        </h2>
        <Link
          to="/admin/payment-webhook-events"
          className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center"
        >
          전체 보기 <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      </div>
      {rows === null ? (
        <div className="py-3 flex justify-center">
          <Loader2 className="h-4 w-4 animate-spin text-gold" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">최근 실패한 웹훅이 없습니다.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id} className="text-xs flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className="bg-destructive/15 text-destructive border-destructive/30"
              >
                {r.status}
              </Badge>
              <span className="text-muted-foreground">{r.failure_stage ?? "-"}</span>
              <span className="font-medium">{r.error_code ?? r.event_type}</span>
              {r.response_status !== null && (
                <span className="text-muted-foreground">HTTP {r.response_status}</span>
              )}
              <span className="truncate max-w-[280px] text-muted-foreground">
                {r.error_message}
              </span>
              <span className="ml-auto text-muted-foreground">
                {new Date(r.created_at).toLocaleString("ko-KR")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
