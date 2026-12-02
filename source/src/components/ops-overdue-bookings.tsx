import { safeActionError } from "@/lib/action-error";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";

/** 입금 기한이 지난 미결제 예약을 운영 대시보드에 경고로 노출한다. */

type OverdueRow = {
  id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  price: number;
  status: string;
  payment_due_at: string;
  depositor_name: string | null;
  tarotist_name: string | null;
  overdue_hours: number | null;
};

const GRACE_OPTIONS = [0, 6, 24] as const;
const GRACE_LABEL: Record<number, string> = {
  0: "기한 경과 즉시",
  6: "6시간 초과",
  24: "24시간 초과",
};

export function OpsOverdueBookings() {
  const [rows, setRows] = useState<OverdueRow[]>([]);
  const [grace, setGrace] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await supabase.rpc("list_overdue_unpaid_bookings", {
      _grace_hours: grace,
    });
    if (err) setError(safeActionError(err, "미입금 예약을 불러오지 못했습니다."));
    else {
      setRows((data ?? []) as OverdueRow[]);
      setError(null);
    }
    setLoading(false);
  }, [grace]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <Card data-testid="ops-overdue-bookings">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <AlertTriangle
            className={
              rows.length > 0 ? "h-4 w-4 text-destructive" : "h-4 w-4 text-muted-foreground"
            }
          />
          입금 지연 예약
          <Badge
            variant={rows.length > 0 ? "destructive" : "secondary"}
            data-testid="overdue-count"
          >
            {rows.length}건
          </Badge>
        </CardTitle>
        <div className="flex items-center gap-1">
          {GRACE_OPTIONS.map((g) => (
            <Button
              key={g}
              size="sm"
              variant={grace === g ? "default" : "outline"}
              onClick={() => setGrace(g)}
            >
              {GRACE_LABEL[g]}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        {loading && rows.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </p>
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">입금 기한이 지난 미결제 예약이 없어요.</p>
        ) : (
          <>
            <p className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
              입금 기한이 지난 미결제 예약 {rows.length}건이 있어요. 입금 확인 또는 안내가
              필요합니다.
            </p>
            <ul className="divide-y">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="text-sm">
                    <span className="font-medium">
                      {r.booking_date} {String(r.booking_time).slice(0, 5)}
                    </span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {r.tarotist_name ?? "상담사"} · {r.party_size}명 ·{" "}
                      {r.price.toLocaleString()}원
                    </span>
                    <div className="text-xs text-muted-foreground">
                      기한 {new Date(r.payment_due_at).toLocaleString("ko-KR")} ·{" "}
                      {Math.max(0, Math.floor(Number(r.overdue_hours ?? 0)))}시간 경과
                      {r.depositor_name ? ` · 입금자명 ${r.depositor_name}` : ""}
                    </div>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <Link to="/booking/$bookingId" params={{ bookingId: r.id }}>
                      예약 보기
                    </Link>
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
