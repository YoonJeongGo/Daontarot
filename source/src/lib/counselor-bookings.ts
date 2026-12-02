import { z } from "zod";
import { parseYmd } from "./format-booking-date";

export const counselorBookingLabels = {
  all: "전체",
  pending_payment: "입금 대기",
  confirmed: "예약 확정",
  completed: "상담 완료",
  cancelled: "예약 취소",
} as const;
export const counselorBookingSearchSchema = z
  .object({
    profile: z.union([z.uuid(), z.literal("invalid")]).optional(),
    status: z
      .enum(["all", "pending_payment", "confirmed", "completed", "cancelled"])
      .default("all"),
    page: z.number().int().min(1).max(10000).default(1),
  })
  .strict();
export type CounselorBookingSearch = z.infer<typeof counselorBookingSearchSchema>;

export function availabilitySearch(raw: Record<string, unknown>): {
  profile?: string;
  view?: "reviews";
  date?: string;
} {
  const search: { profile?: string; view?: "reviews"; date?: string } = {};
  if (raw.profile !== undefined)
    search.profile =
      typeof raw.profile === "string" &&
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(raw.profile)
        ? raw.profile.toLowerCase()
        : "invalid";
  if (raw.view === "reviews") search.view = "reviews";
  if (typeof raw.date === "string" && parseYmd(raw.date)) search.date = raw.date;
  return search;
}

export function readCounselorBookingSearch(raw: Record<string, unknown>): CounselorBookingSearch {
  const page =
    typeof raw.page === "number" || (typeof raw.page === "string" && /^\d+$/.test(raw.page))
      ? Number(raw.page)
      : 1;
  return {
    profile:
      raw.profile === undefined
        ? undefined
        : z.uuid().safeParse(raw.profile).success
          ? String(raw.profile).toLowerCase()
          : "invalid",
    status:
      typeof raw.status === "string" && Object.hasOwn(counselorBookingLabels, raw.status)
        ? (raw.status as CounselorBookingSearch["status"])
        : "all",
    page: Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
  };
}

export function counselorBookingsHref(search: CounselorBookingSearch): string {
  const params = new URLSearchParams();
  if (search.profile) params.set("profile", search.profile);
  if (search.status !== "all") params.set("status", search.status);
  if (search.page !== 1) params.set("page", String(search.page));
  return "/counselor-bookings" + (params.size ? "?" + params.toString() : "");
}

/** The detail screen can return only to this fixed, reconstructed list route. */
export function safeCounselorBookingsReturn(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 250 ||
    !/^\/counselor-bookings(?:\?|$)/.test(value) ||
    /[#\\\s]/.test(value) ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    return;
  const url = new URL(value, "https://return.invalid");
  const params = url.searchParams;
  for (const k of params.keys())
    if (!["profile", "status", "page"].includes(k) || params.getAll(k).length !== 1) return;
  if (params.has("profile") && !z.uuid().safeParse(params.get("profile")).success) return;
  if (params.has("status") && !Object.hasOwn(counselorBookingLabels, params.get("status")!)) return;
  if (params.has("page") && !/^(?:[1-9]\d{0,3}|10000)$/.test(params.get("page")!)) return;
  return counselorBookingsHref(readCounselorBookingSearch(Object.fromEntries(params)));
}
