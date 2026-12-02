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
