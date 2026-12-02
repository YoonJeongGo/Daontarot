import { z } from "zod";
import { inquiryInboxStatuses, type InquiryInboxStatus } from "./inquiry-chat";
import { inquiryPurposeKinds, type InquiryPurposeKind } from "./inquiry-purpose";

export type InquiryInboxSearch = {
  query: string;
  status: InquiryInboxStatus;
  page: number;
  position: number;
  counselorId?: string;
  bookingId?: string;
  purpose?: InquiryPurposeKind;
  chat15Party?: number;
};
export const inquiryInboxLabels: Record<InquiryInboxStatus, string> = {
  all: "전체",
  inquiry: "문의",
  pending: "입금 대기",
  confirmed: "예약 확정",
  completed: "상담 완료",
  cancelled: "예약 취소",
};
const numeric = (value: unknown, fallback: number, max: number) => {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value)))
    return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= fallback && number <= max ? number : fallback;
};
export function readInquiryInboxSearch(input: Record<string, unknown>): InquiryInboxSearch {
  const counselorId = z.string().uuid().optional().catch(undefined).parse(input.counselorId);
  const purpose = z.enum(inquiryPurposeKinds).optional().catch(undefined).parse(input.purpose);
  const party = input.chat15Party;
  return {
    query: z
      .string()
      .trim()
      .max(80)
      .catch("")
      .parse(input.query ?? ""),
    status: z
      .enum(inquiryInboxStatuses)
      .catch("all")
      .parse(input.status ?? "all"),
    page: numeric(input.page, 1, 1000),
    position: numeric(input.position, 0, 10000000),
    counselorId,
    bookingId: z.string().uuid().optional().catch(undefined).parse(input.bookingId),
    purpose,
    ...(counselorId &&
    purpose === "booking_availability" &&
    (typeof party === "number" || typeof party === "string") &&
    /^[1-6]$/.test(String(party))
      ? { chat15Party: Number(party) }
      : {}),
  };
}
function inboxParams(input: InquiryInboxSearch) {
  const state = readInquiryInboxSearch(input);
  const query = new URLSearchParams();
  if (state.query) query.set("query", state.query);
  if (state.status !== "all") query.set("status", state.status);
  if (state.page !== 1) query.set("page", String(state.page));
  if (state.position) query.set("position", String(state.position));
  if (state.counselorId) query.set("counselorId", state.counselorId);
  if (state.bookingId) query.set("bookingId", state.bookingId);
  if (state.purpose) query.set("purpose", state.purpose);
  if (state.chat15Party) query.set("chat15Party", String(state.chat15Party));
  return query;
}
export function inquiryInboxHref(input: InquiryInboxSearch): string {
  const query = inboxParams(input);
  return "/messages" + (query.size ? "?" + query.toString() : "");
}
export function inquiryConversationHref(
  roomId: string,
  input: InquiryInboxSearch,
  quotes: boolean,
) {
  const query = inboxParams(input);
  if (quotes) query.set("quoteView", "1");
  return "/messages/" + encodeURIComponent(roomId) + (query.size ? "?" + query.toString() : "");
}
