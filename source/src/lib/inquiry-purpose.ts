import { z } from "zod";
export const inquiryPurposeKinds = [
  "booking_availability",
  "booking_change",
  "usage",
  "phone_availability",
  "visit_availability",
  "addon_service",
  "other",
] as const;
export type InquiryPurposeKind = (typeof inquiryPurposeKinds)[number];
export type InquiryPurpose = {
  kind: InquiryPurposeKind;
  bookingId: string | null;
  revision: number;
  updatedAt: string;
};
export const inquiryPurposeLabels: Record<InquiryPurposeKind, string> = {
  booking_availability: "예약 시간 문의",
  booking_change: "예약 변경·취소 문의",
  usage: "이용 방법 문의",
  phone_availability: "전화 상담 문의",
  visit_availability: "방문 상담 문의",
  addon_service: "작명·부적·강의 등 부가서비스 문의",
  other: "기타 문의",
};
// Editable examples only. An example must never promise availability or change a booking.
export const inquiryStarters: Record<InquiryPurposeKind, { customer: string; counselor: string }> =
  {
    booking_availability: {
      customer: "예약할 수 있는 날짜와 시간을 알려주실 수 있나요?",
      counselor: "상담을 원하시는 날짜와 시간대를 알려주시겠어요?",
    },
    booking_change: {
      customer: "예약을 변경하거나 취소하려면 어떻게 해야 하나요?",
      counselor: "어느 날짜에 예약하신 상담을 변경하거나 취소하고 싶으신가요?",
    },
    usage: {
      customer: "예약한 상담방에는 어떻게 들어가나요?",
      counselor: "예약부터 상담방 입장까지 어느 단계에서 도움이 필요하신가요?",
    },
    phone_availability: {
      customer: "전화 외에 어떤 방식으로 상담받을 수 있나요?",
      counselor: "이곳에서는 전화 연결을 지원하지 않아요. 채팅 상담 방법을 안내해 드릴까요?",
    },
    visit_availability: {
      customer: "방문하지 않고 상담받는 방법을 알려주실 수 있나요?",
      counselor: "이곳에서는 방문 예약을 지원하지 않아요. 온라인 상담을 안내해 드릴까요?",
    },
    addon_service: {
      customer: "신청할 수 있는 부가서비스와 비용을 알려주실 수 있나요?",
      counselor: "어떤 부가서비스가 궁금하신가요?",
    },
    other: {
      customer: "안녕하세요. 상담 전에 궁금한 점이 있어요.",
      counselor: "안녕하세요. 무엇이 궁금하신가요?",
    },
  };
export const inquiryPurposeNotice = (kind?: InquiryPurposeKind | "") =>
  kind === "phone_availability"
    ? "전화 연결 서비스는 제공하지 않아요."
    : kind === "visit_availability"
      ? "방문 예약 서비스는 제공하지 않아요."
      : null;
const uuid = z.string().uuid();
export const inquiryPurposeOpenSchema = z
  .object({
    counselorId: uuid,
    expectedActorId: uuid.optional(),
    purpose: z.enum(inquiryPurposeKinds),
    bookingId: uuid.nullable().default(null),
    requestId: uuid,
  })
  .strict();
export const inquiryPurposeUpdateSchema = z
  .object({
    roomId: uuid,
    expectedActorId: uuid.optional(),
    purpose: z.enum(inquiryPurposeKinds),
    bookingId: uuid.nullable().default(null),
    expectedRevision: z.number().int().min(0).max(2147483647),
    requestId: uuid,
  })
  .strict();
export function matchesInquiryPurpose(
  value: InquiryPurpose | null | undefined,
  kind: InquiryPurposeKind,
  bookingId: string | null,
) {
  return value?.kind === kind && value.bookingId === bookingId;
}
