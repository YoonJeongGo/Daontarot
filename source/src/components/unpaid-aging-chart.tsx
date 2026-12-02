import { safeActionError } from "@/lib/action-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Loader2, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/toast-dedupe";

/**
 * 입금 대기 예약이 접수된 뒤 입금 완료 또는 기한 경과까지 걸린 시간을 구간별 차트로 보여주고,
 * 기한이 지난 예약에 관리자가 취소 사유를 남길 수 있게 한다.
 */

type AgingRow = {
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

const DAY_OPTIONS = [7, 30, 90] as const;

const BUCKETS = [
  { label: "6시간 이내", max: 6 },
  { label: "6~12시간", max: 12 },
  { label: "12~24시간", max: 24 },
  { label: "24~48시간", max: 48 },
  { label: "48시간 초과", max: Infinity },
] as const;

type Outcome = "paid" | "overdue" | "waiting";

function outcomeOf(r: AgingRow): Outcome {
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

export function UnpaidAgingChart({ canEdit = false }: { canEdit?: boolean }) {
  const [days, setDays] = useState<number>(30);
  const [rows, setRows] = useState<AgingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await supabase.rpc("list_unpaid_aging", {
      _days: days,
    });
    if (err) setError(safeActionError(err, "미입금 현황을 불러오지 못했습니다."));
    else {
      setError(null);
      setRows((data ?? []) as AgingRow[]);
    }
    setLoading(false);
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const buckets = useMemo(() => buildAgingBuckets(rows), [rows]);
  const overdue = useMemo(() => rows.filter((r) => outcomeOf(r) === "overdue"), [rows]);
  const avgHours = useMemo(() => {
    const done = rows.filter((r) => outcomeOf(r) !== "waiting");
    if (done.length === 0) return null;
    return done.reduce((s, r) => s + Number(r.hours_to_resolution ?? 0), 0) / done.length;
  }, [rows]);

  const saveReason = async (bookingId: string) => {
    setSaving(true);
    const { error: err } = await supabase.rpc("set_booking_cancel_reason", {
      _booking_id: bookingId,
      _reason: reason,
    });
    setSaving(false);
    if (err) {
      toast.error(safeActionError(err, "취소 사유를 저장하지 못했습니다."));
      return;
    }
    toast.success("취소 사유를 저장했어요");
    setEditId(null);
    await load();
  };

  return (
    <Card data-testid="unpaid-aging-chart">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">
          입금 대기 소요 시간
          {avgHours !== null && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              평균 {avgHours.toFixed(1)}시간
            </span>
          )}
        </CardTitle>
        <div className="flex items-center gap-1">
          {DAY_OPTIONS.map((d) => (
            <Button
              key={d}
              size="sm"
              variant={days === d ? "default" : "outline"}
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              data-testid={`aging-days-${d}`}
            >
              최근 {d}일
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              예약 접수 후 입금 완료 또는 기한 경과까지 걸린 시간을 구간별로 보여줘요.
            </p>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={buckets}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tick={{ fontSize: 12 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="입금완료" stackId="a" fill="hsl(var(--primary))" />
                  <Bar dataKey="기한경과" stackId="a" fill="hsl(var(--destructive))" />
                  <Bar dataKey="대기중" stackId="a" fill="hsl(var(--muted-foreground))" />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <h3 className="mt-6 flex items-center gap-2 text-sm font-medium">
              기한 경과 예약
              <Badge variant={overdue.length > 0 ? "destructive" : "secondary"}>
                {overdue.length}건
              </Badge>
            </h3>
            <ul className="mt-2 divide-y" data-testid="aging-overdue-list">
              {overdue.length === 0 && (
                <li className="py-3 text-sm text-muted-foreground">
                  기한이 지난 입금 대기 예약이 없어요.
                </li>
              )}
              {overdue.map((r) => (
                <li key={r.id} className="py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {r.booking_date} {String(r.booking_time).slice(0, 5)}
                    </span>
                    <span className="text-muted-foreground">
                      {r.tarotist_name ?? "상담사"} · {r.price.toLocaleString()}원 ·{" "}
                      {Number(r.hours_to_resolution ?? 0).toFixed(1)}시간 소요
                    </span>
                    {r.auto_cancelled_at && <Badge variant="outline">자동 취소</Badge>}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">
                      취소 사유: {r.cancel_reason ?? "미입력"}
                    </span>
                    {canEdit &&
                      (editId === r.id ? (
                        <>
                          <Input
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            className="h-8 w-64"
                            aria-label="취소 사유 입력"
                            placeholder="예: 입금 기한 경과"
                          />
                          <Button
                            size="sm"
                            disabled={saving}
                            onClick={() => void saveReason(r.id)}
                            data-testid="save-cancel-reason"
                          >
                            저장
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setEditId(null)}>
                            취소
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditId(r.id);
                            setReason(r.cancel_reason ?? "");
                          }}
                          data-testid="edit-cancel-reason"
                        >
                          취소 사유 입력
                        </Button>
                      ))}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
