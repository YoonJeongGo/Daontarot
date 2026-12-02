import { useCallback, useEffect, useState } from "react";
import { safeActionError } from "@/lib/action-error";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { toast } from "@/lib/toast-dedupe";
import {
  PAYMENT_STATUS_LABEL,
  PAYMENT_STATUS_VARIANT,
  toPaymentStatus,
  type PaymentStatus,
} from "@/lib/payment-status";

const RANGES: { days: number; label: string }[] = [
  { days: 7, label: "최근 7일" },
  { days: 30, label: "최근 30일" },
  { days: 90, label: "최근 90일" },
];

const STATUSES: { value: string; label: string }[] = [
  { value: "pending_payment", label: "입금대기" },
  { value: "confirmed", label: "예약확정" },
  { value: "completed", label: "상담완료" },
  { value: "cancelled", label: "취소" },
];

type Stats = {
  total_bookings: number;
  total_guests: number;
  confirmed_bookings: number;
  completed_bookings: number;
  cancelled_bookings: number;
  pending_bookings: number;
  unpaid_bookings: number;
  unpaid_amount: number;
  paid_amount: number;
  confirm_rate: number;
  refunded_bookings: number;
  refunded_amount: number;
};

type Row = {
  id: string;
  booking_date: string;
  booking_time: string;
  party_size: number;
  price: number;
  status: string;
  paid_at: string | null;
  tarotist_name: string | null;
  payment_status: string;
  refund_amount: number | null;
  refunded_at: string | null;
};

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "입금대기",
  confirmed: "예약확정",
  completed: "상담완료",
  cancelled: "취소",
};

function isoDate(offsetDays: number) {
  const d = new Date(Date.now() + 9 * 3_600_000 + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function OpsBookingStats() {
  const { isAdmin } = useAdminAccess();
  const [days, setDays] = useState(30);
  const [statuses, setStatuses] = useState<string[]>(STATUSES.map((s) => s.value));
  const [stats, setStats] = useState<Stats | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const args: { _from: string; _to: string; _statuses?: string[] } = {
      _from: isoDate(-days),
      _to: isoDate(90),
      ...(statuses.length === STATUSES.length ? {} : { _statuses: statuses }),
    };
    const [s, r] = await Promise.all([
      supabase.rpc("get_booking_ops_stats", args),
      supabase.rpc("list_booking_ops_rows", { ...args, _limit: 200 }),
    ]);
    if (s.error || r.error) {
      setError(safeActionError(s.error ?? r.error, "예약 현황을 불러오지 못했습니다."));
    } else {
      setError(null);
      setStats(((s.data ?? [])[0] as Stats) ?? null);
      setRows((r.data ?? []) as Row[]);
    }
    setLoading(false);
  }, [days, statuses]);

  useEffect(() => {
    void load();
  }, [load]);

  // 다른 화면(예약자 관리 등)에서 입금 확인 처리가 일어나면 통계를 자동으로 다시 불러온다.
  useEffect(() => {
    const channel = supabase
      .channel("ops-booking-stats")
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, () => {
        void load();
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [load]);

  const toggle = (value: string) =>
    setStatuses((cur) =>
      cur.includes(value)
        ? cur.length === 1
          ? cur
          : cur.filter((v) => v !== value)
        : [...cur, value],
    );

  /** 관리자가 예약의 결제 상태(결제 완료 / 미결제 / 환불)를 직접 변경한다. */
  const changePaymentStatus = async (row: Row, next: PaymentStatus) => {
    let refundAmount: number | null = null;
    if (next === "refunded") {
      const input = window.prompt(
        "환불 금액을 입력하세요 (원)",
        String(row.refund_amount ?? row.price),
      );
      if (input === null) return;
      const parsed = Number(input.replace(/[^\d]/g, ""));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > row.price) {
        toast.error("환불 금액은 0원 이상, 예약 금액 이하로 입력해주세요");
        return;
      }
      refundAmount = parsed;
    }
    setBusyId(row.id);
    const { error: rpcError } = await supabase.rpc("set_booking_payment_status", {
      _booking_id: row.id,
      _status: next,
      ...(refundAmount === null ? {} : { _refund_amount: refundAmount }),
    });

    setBusyId(null);
    if (rpcError) {
      toast.error(
        safeActionError(rpcError, "결제 상태를 바꾸지 못했습니다. 최신 예약을 다시 확인해 주세요."),
      );
      return;
    }
    toast.success(`결제 상태를 ${PAYMENT_STATUS_LABEL[next]}(으)로 변경했습니다`);
    await load();
  };

  return (
    <Card
      className="mt-6"
      data-testid="ops-booking-stats"
      data-loading={loading ? "true" : "false"}
    >
      <CardHeader>
        <CardTitle className="text-base">타로 상담 예약 현황</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="예약 기간 필터">
          {RANGES.map((r) => (
            <Button
              key={r.days}
              type="button"
              size="sm"
              variant={days === r.days ? "default" : "outline"}
              aria-pressed={days === r.days}
              onClick={() => setDays(r.days)}
            >
              {r.label}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
            새로고침
          </Button>
        </div>

        <div className="flex flex-wrap gap-4" role="group" aria-label="예약 상태 필터">
          {STATUSES.map((s) => (
            <label key={s.value} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={statuses.includes(s.value)}
                onCheckedChange={() => toggle(s.value)}
              />
              {s.label}
            </label>
          ))}
        </div>

        {error && (
          <p className="text-sm text-destructive" role="alert">
            예약 현황을 불러오지 못했습니다: {error}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
          <Stat
            label="예약 건수"
            value={`${stats?.total_bookings ?? 0}건`}
            testId="ops-booking-total"
          />
          <Stat
            label="예약자 수"
            value={`${stats?.total_guests ?? 0}명`}
            testId="ops-booking-guests"
          />
          <Stat
            label="예약률(확정+완료)"
            value={`${stats?.confirm_rate ?? 0}%`}
            testId="ops-booking-rate"
          />
          <Stat
            label="미결제"
            value={`${stats?.unpaid_bookings ?? 0}건 / ${(stats?.unpaid_amount ?? 0).toLocaleString()}원`}
            testId="ops-booking-unpaid"
          />
          <Stat
            label="결제 완료 금액"
            value={`${(stats?.paid_amount ?? 0).toLocaleString()}원`}
            testId="ops-booking-paid"
          />
          <Stat
            label="환불"
            value={`${stats?.refunded_bookings ?? 0}건 / ${(stats?.refunded_amount ?? 0).toLocaleString()}원`}
            testId="ops-booking-refunded"
          />
        </div>

        <ul className="space-y-2" data-testid="ops-booking-rows" data-row-count={rows.length}>
          {rows.map((b) => {
            const ps = toPaymentStatus(b.payment_status);
            return (
              <li
                key={b.id}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
              >
                <span className="font-medium">
                  {b.booking_date} {b.booking_time.slice(0, 5)}
                </span>
                <span className="text-muted-foreground">{b.tarotist_name ?? "-"}</span>
                <span className="text-muted-foreground">{b.party_size}명</span>
                <span className="tabular-nums">{b.price.toLocaleString()}원</span>
                <Badge variant={b.status === "cancelled" ? "outline" : "secondary"}>
                  {STATUS_LABEL[b.status] ?? b.status}
                </Badge>
                <Badge variant={PAYMENT_STATUS_VARIANT[ps]} data-testid="ops-payment-status">
                  {PAYMENT_STATUS_LABEL[ps]}
                  {ps === "refunded" && b.refund_amount
                    ? ` ${b.refund_amount.toLocaleString()}원`
                    : ""}
                </Badge>
                {isAdmin && (
                  <div className="ml-auto flex gap-1" role="group" aria-label="결제 상태 변경">
                    {(["paid", "unpaid", "refunded"] as PaymentStatus[])
                      .filter((next) => next !== ps)
                      .map((next) => (
                        <Button
                          key={next}
                          size="sm"
                          variant="outline"
                          disabled={busyId === b.id}
                          onClick={() => void changePaymentStatus(b, next)}
                        >
                          {PAYMENT_STATUS_LABEL[next]}로 변경
                        </Button>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
          {rows.length === 0 && !loading && (
            <li className="text-sm text-muted-foreground">선택한 조건에 예약 내역이 없습니다.</li>
          )}
        </ul>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-base font-semibold tabular-nums" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}
