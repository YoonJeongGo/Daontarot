import type { CancelBookingResult } from "@/lib/cancel-booking.functions";

export type BookingCancelEvent =
  | {
      type: "booking_cancel_success";
      bookingId: string;
      wasPaid: boolean;
      refundPolicy: CancelBookingResult["refundPolicy"];
      refundAmount: number;
      durationMs: number;
      source: string;
      at: string;
      idempotencyKey: string;
    }
  | {
      type: "booking_cancel_failure";
      bookingId: string;
      wasPaid: boolean;
      message: string;
      durationMs: number;
      source: string;
      at: string;
      idempotencyKey: string;
    };

type Listener = (event: BookingCancelEvent) => void;
const listeners = new Set<Listener>();

/** Subscribe to all cancel events (useful for tests / analytics adapters). */
export function onBookingCancelEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Emit an event to listeners, window CustomEvent, and dev console. */
export function emitBookingCancelEvent(event: BookingCancelEvent): void {
  for (const l of Array.from(listeners)) {
    try {
      l(event);
    } catch {
      // listener errors must not break the cancel flow
    }
  }
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent("booking-cancel", { detail: event }));
    } catch {
      // ignore
    }
    if (import.meta.env.DEV) {
      console.info("[analytics]", event.type, event);
    }
  }
}
