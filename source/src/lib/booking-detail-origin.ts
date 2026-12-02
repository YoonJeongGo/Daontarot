import { safeCounselorBookingsReturn } from "./counselor-bookings";
import { inquiryRoomSchema } from "./inquiry-chat";
import { safePaymentHistoryReturn } from "./payment-history";

const keys = ["historyReturn", "bookingListReturn", "inquiryRoom"] as const;
export type BookingDetailOrigin = Partial<Record<(typeof keys)[number], string>>;

export function bookingDetailOrigin(raw: Record<string, unknown>): BookingDetailOrigin {
  const historyReturn = safePaymentHistoryReturn(raw.historyReturn);
  if (historyReturn) return { historyReturn };
  const bookingListReturn = safeCounselorBookingsReturn(raw.bookingListReturn);
  if (bookingListReturn) return { bookingListReturn };
  // Carry only the room UUID, never an arbitrary return URL or conversation contents.
  const room = inquiryRoomSchema.shape.roomId.safeParse(raw.inquiryRoom);
  return room.success ? { inquiryRoom: room.data } : {};
}

export function bookingDetailOriginFromUrl(search: URLSearchParams): BookingDetailOrigin {
  return bookingDetailOrigin(
    Object.fromEntries(
      keys.map((key) => {
        const values = search.getAll(key);
        return [key, values.length === 1 ? values[0] : undefined];
      }),
    ),
  );
}

export function bookingDetailHref(bookingId: string, origin: BookingDetailOrigin): string {
  const search = new URLSearchParams();
  for (const key of keys) {
    const value = origin[key];
    if (value) {
      search.set(key, value);
      break;
    }
  }
  return `/booking/${bookingId}${search.size ? `?${search}` : ""}`;
}
