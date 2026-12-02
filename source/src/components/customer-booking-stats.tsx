import { useMemo, useState } from "react";
import {
  Bar,
  CartesianGrid,
  Legend,
  Line,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { parseYmd, dayOfWeek, WEEKDAY_LABELS } from "@/lib/format-booking-date";
import { toPaymentStatus } from "@/lib/payment-status";

/** 예약자 관리 화면용 통계 — 예약 건수 / 평균 예약 금액 / 입금 대기 건수를 요일별·월별로 보여준다. */

export type StatsBooking = {
  booking_date: string;
  price: number;
  status: string;
  payment_status: string;
};

type Bucket = {
  label: string;
  count: number;
  avgPrice: number;
  unpaid: number;
};

function buildBuckets(bookings: StatsBooking[], mode: "weekday" | "month"): Bucket[] {
  const acc = new Map<string, { count: number; sum: number; unpaid: number; order: string }>();

  if (mode === "weekday") {
    WEEKDAY_LABELS.forEach((label, i) =>
      acc.set(label, { count: 0, sum: 0, unpaid: 0, order: String(i) }),
    );
  }

  for (const b of bookings) {
    const parts = parseYmd(b.booking_date);
    if (!parts) continue;
    const key =
      mode === "weekday"
        ? WEEKDAY_LABELS[dayOfWeek(parts.year, parts.month, parts.day)]
        : `${parts.year}-${String(parts.month).padStart(2, "0")}`;
    const cur = acc.get(key) ?? { count: 0, sum: 0, unpaid: 0, order: key };
    cur.count += 1;
    cur.sum += b.price ?? 0;
    if (toPaymentStatus(b.payment_status) === "unpaid" && b.status !== "cancelled") {
      cur.unpaid += 1;
    }
    acc.set(key, cur);
  }

  return [...acc.entries()]
    .sort((a, b) => (a[1].order < b[1].order ? -1 : 1))
    .map(([label, v]) => ({
      label: mode === "month" ? label.replace("-", "년 ") + "월" : label,
      count: v.count,
      avgPrice: v.count ? Math.round(v.sum / v.count) : 0,
      unpaid: v.unpaid,
    }));
}

function StatsChart({ data }: { data: Bucket[] }) {
  if (data.every((d) => d.count === 0)) {
    return <p className="py-8 text-center text-sm text-muted-foreground">표시할 예약이 없어요.</p>;
  }
  return (
    <ResponsiveContainer width="100%" height={280}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="label" tick={{ fontSize: 12, fill: "var(--muted-foreground)" }} />
        <YAxis
          yAxisId="left"
          allowDecimals={false}
          tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
        />
        <YAxis
          yAxisId="right"
          orientation="right"
          tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
          tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
        />
        <Tooltip
          contentStyle={{
            background: "var(--popover)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            color: "var(--popover-foreground)",
            fontSize: 12,
          }}
          formatter={(value: number, name: string) =>
            name === "평균 예약 금액" ? [`${value.toLocaleString()}원`, name] : [`${value}건`, name]
          }
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar
          yAxisId="left"
          dataKey="count"
          name="예약 건수"
          fill="var(--primary)"
          radius={[4, 4, 0, 0]}
        />
        <Bar
          yAxisId="left"
          dataKey="unpaid"
          name="입금 대기"
          fill="var(--destructive)"
          radius={[4, 4, 0, 0]}
        />
        <Line
          yAxisId="right"
          type="monotone"
          dataKey="avgPrice"
          name="평균 예약 금액"
          stroke="var(--gold)"
          strokeWidth={2}
          dot={{ r: 3 }}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function CustomerBookingStats({ bookings }: { bookings: StatsBooking[] }) {
  const [tab, setTab] = useState<"weekday" | "month">("weekday");
  const weekday = useMemo(() => buildBuckets(bookings, "weekday"), [bookings]);
  const month = useMemo(() => buildBuckets(bookings, "month"), [bookings]);

  const total = bookings.length;
  const avg = total ? Math.round(bookings.reduce((s, b) => s + (b.price ?? 0), 0) / total) : 0;
  const unpaid = bookings.filter(
    (b) => toPaymentStatus(b.payment_status) === "unpaid" && b.status !== "cancelled",
  ).length;

  return (
    <Card className="mb-6" data-testid="customer-stats">
      <CardHeader>
        <CardTitle className="text-base">예약 통계</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="mb-4 grid grid-cols-3 gap-3 text-sm">
          <div className="rounded-md border p-3">
            <p className="text-muted-foreground">예약 건수</p>
            <p className="mt-1 text-lg font-semibold tabular-nums" data-testid="stats-count">
              {total}건
            </p>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-muted-foreground">평균 예약 금액</p>
            <p className="mt-1 text-lg font-semibold tabular-nums" data-testid="stats-avg">
              {avg.toLocaleString()}원
            </p>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-muted-foreground">입금 대기</p>
            <p className="mt-1 text-lg font-semibold tabular-nums" data-testid="stats-unpaid">
              {unpaid}건
            </p>
          </div>
        </div>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "weekday" | "month")}>
          <TabsList className="mb-3">
            <TabsTrigger value="weekday" data-testid="stats-tab-weekday">
              요일별
            </TabsTrigger>
            <TabsTrigger value="month" data-testid="stats-tab-month">
              월별
            </TabsTrigger>
          </TabsList>
          <TabsContent value="weekday">
            <StatsChart data={weekday} />
          </TabsContent>
          <TabsContent value="month">
            <StatsChart data={month} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
