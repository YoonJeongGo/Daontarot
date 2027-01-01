export type CancelPreviewInfo = {
  kind: "full" | "none" | "not_paid";
  amount: number;
  hours: number;
  price: number;
};

export type BookingForCancel = {
  id: string;
  booking_date: string;
  booking_time: string;
  price: number;
  deposit_reported_at?: string | null;
  deposit_flagged_at?: string | null;
  paid_at: string | null;
};

type BookingStart = Pick<BookingForCancel, "booking_date" | "booking_time">;

export function getHoursUntilStart(b: BookingStart, now = Date.now()) {
  const t = b.booking_time.length >= 8 ? b.booking_time.slice(0, 8) : `${b.booking_time}:00`;
  const startMs = Date.parse(`${b.booking_date}T${t}+09:00`);
  return (startMs - now) / (60 * 60 * 1000);
}

// Customer-facing preview only. The cancellation RPC checks the locked row again.
const cancellationHours = 24;

export function withinCancellationWindow(booking: BookingStart, now = Date.now()) {
  return getHoursUntilStart(booking, now) >= cancellationHours;
}

export function needsDepositSupport(booking: BookingForCancel) {
  return !booking.paid_at && !!(booking.deposit_reported_at || booking.deposit_flagged_at);
}

export function cancellationPreview(
  booking: BookingForCancel,
  now = Date.now(),
): CancelPreviewInfo {
  const hours = getHoursUntilStart(booking, now);
  const price = booking.price;
  if (hours < cancellationHours) return { kind: "none", amount: 0, hours, price };
  if (!booking.paid_at) return { kind: "not_paid", amount: 0, hours, price };
  if (!Number.isFinite(hours)) return { kind: "none", amount: 0, hours, price };
  return { kind: "full", amount: price, hours, price };
}
