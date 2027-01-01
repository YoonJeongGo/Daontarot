import type { ReactNode } from "react";
import { Receipt } from "lucide-react";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import type { AdminBooking } from "@/lib/admin-booking-data";
import { formatDate, formatDateTime, statusLabel } from "@/lib/admin-booking-format";
import { reportTime } from "@/lib/admin-booking-filters";

type Props = {
  view: "bookings" | "deposits";
  rows: AdminBooking[];
  renderActions: (booking: AdminBooking) => ReactNode;
};

export function AdminBookingTable({ view, rows, renderActions }: Props) {
  const showDeposit = view === "deposits";
  if (!rows.length) {
    return (
      <div className="rounded-2xl border border-dashed border-gold/20 p-10 text-center text-muted-foreground">
        {showDeposit ? "조건에 맞는 입금 보고가 없습니다." : "조건에 맞는 예약이 없습니다."}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-gold/20 bg-card/40 backdrop-blur-sm overflow-hidden">
      {showDeposit && (
        <div className="flex items-center gap-2 px-5 py-3 border-b border-gold/15">
          <Receipt className="h-4 w-4 text-gold" />
          <p className="text-sm font-medium">사용자가 입금 완료를 보고한 예약 목록</p>
        </div>
      )}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-gold/15">
              {showDeposit && <TableHead className="whitespace-nowrap">보고 시각</TableHead>}
              <TableHead>예약자</TableHead>
              <TableHead>입금자명</TableHead>
              <TableHead>타로 선생님 / 일정</TableHead>
              <TableHead className="text-right whitespace-nowrap">금액</TableHead>
              {showDeposit && <TableHead>입금 메모</TableHead>}
              <TableHead className={showDeposit ? "whitespace-nowrap" : undefined}>상태</TableHead>
              <TableHead className="text-right whitespace-nowrap">작업</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((b) => {
              const s = statusLabel(b.status);
              const time = reportTime(b);
              return (
                <TableRow key={b.id} className="border-gold/10 align-top">
                  {showDeposit && (
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {time ? formatDateTime(time) : "—"}
                    </TableCell>
                  )}
                  <TableCell className="text-sm">{b.profiles?.display_name ?? "—"}</TableCell>
                  <TableCell className="text-sm font-medium">
                    {b.depositor_name ?? "미입력"}
                  </TableCell>
                  <TableCell className="text-sm">
                    <p className="font-medium">{b.tarotists?.name ?? "—"}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {formatDate(b.booking_date)} · {b.booking_time.slice(0, 5)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {b.party_size}명 · {b.duration_min}분
                    </p>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap text-sm text-gold font-semibold">
                    {b.price.toLocaleString()}원
                  </TableCell>
                  {showDeposit && (
                    <TableCell className="text-sm max-w-[260px]">
                      {b.deposit_note ? (
                        <p className="whitespace-pre-line text-muted-foreground">
                          {b.deposit_note}
                        </p>
                      ) : (
                        <span className="text-muted-foreground/60">—</span>
                      )}
                    </TableCell>
                  )}
                  <TableCell>
                    <Badge variant="outline" className={s.className}>
                      {s.label}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">{renderActions(b)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
