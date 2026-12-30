import { depositReview, refundLabel } from "@/lib/deposit-review";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { labelDayButton } from "react-day-picker";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { kstCalendarDay } from "@/lib/booking-slots";
import { formatBookingDate } from "@/lib/format-booking-date";

type CalendarBooking = {
  id: string;
  booking_date: string;
  booking_time: string;
  is_instant?: boolean;
  paid_at?: string | null;
  payment_environment?: string;
  status: string;
  tarotists?: { name: string } | null;
};

export function MyBookingCalendar({
  bookings,
  statusLabels,
}: {
  bookings: CalendarBooking[];
  statusLabels: Readonly<Record<string, string>>;
}) {
  const today = kstCalendarDay();
  const [selectedDay, setSelectedDay] = useState(kstCalendarDay);
  const datesWithBookings = new Set(bookings.map((booking) => booking.booking_date));
  const date = format(selectedDay, "yyyy-MM-dd");
  const items = bookings
    .filter((booking) => booking.booking_date === date)
    .sort((a, b) => a.booking_time.localeCompare(b.booking_time));

  return (
    <section aria-label="예약 달력" className="grid gap-5 rounded-2xl border bg-card/40 p-3 sm:p-5">
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <Calendar
            mode="single"
            required
            selected={selectedDay}
            defaultMonth={selectedDay}
            onSelect={setSelectedDay}
            today={today}
            locale={ko}
            showOutsideDays={false}
            modifiers={{ hasBooking: (day) => datesWithBookings.has(format(day, "yyyy-MM-dd")) }}
            modifiersClassNames={{
              hasBooking: "[&>button]:underline [&>button]:underline-offset-4",
            }}
            labels={{
              labelDayButton: (day, modifiers, options, dateLib) => {
                const label = labelDayButton(day, modifiers, options, dateLib);
                return modifiers.hasBooking ? `${label}, 예약 있음` : label;
              },
              labelPrevious: () => "이전 달",
              labelNext: () => "다음 달",
            }}
            className="mx-auto max-w-full bg-transparent px-0 max-sm:[&_td>button]:min-h-8 max-sm:[&_td>button]:min-w-0 sm:px-3"
          />
          <p className="text-center text-sm text-muted-foreground">
            밑줄이 있는 날에 예약이 있어요.
          </p>
        </div>
        <div className="min-w-0 space-y-3">
          <h2 className="font-semibold">{formatBookingDate(date)}</h2>
          <p role="status" className="text-sm text-muted-foreground">
            {items.length ? `예약 ${items.length}건` : "선택한 날에 예약이 없어요."}
          </p>
          {items.length > 0 && (
            <ul className="space-y-2">
              {items.map((booking) => (
                <li
                  key={booking.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
                >
                  <div className="min-w-0 max-w-full [overflow-wrap:anywhere]">
                    <p>{booking.tarotists?.name ?? "타로 선생님"}</p>
                    <p className="text-sm text-muted-foreground">
                      {booking.is_instant ? "실시간 상담" : booking.booking_time.slice(0, 5)} ·{" "}
                      {refundLabel(booking) ??
                        depositReview(booking) ??
                        statusLabels[booking.status] ??
                        booking.status}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" asChild>
                    {booking.is_instant &&
                    booking.status === "cancelled" &&
                    booking.paid_at &&
                    booking.payment_environment === "live" ? (
                      <Link to="/consult-room/$bookingId" params={{ bookingId: booking.id }}>
                        입장·환불 확인
                      </Link>
                    ) : (
                      <Link to="/booking/$bookingId" params={{ bookingId: booking.id }}>
                        예약 상세
                      </Link>
                    )}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
