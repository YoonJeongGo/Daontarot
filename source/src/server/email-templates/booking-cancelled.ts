/**
 * 다온신타로 - 예약 취소 이메일 템플릿
 */
import { baseLayout } from "./_layout";
import { REFUND_TIMING_NOTICE } from "../../lib/refund-notice";

export interface BookingCancelledData {
  userName: string;
  tarotistName: string;
  bookingDate: string;
  bookingTime: string;
  durationMin: number;
  refundAmount?: number; // 환불 금액 (있을 때만 표시)
  bookingId: string;
  rebookUrl: string; // 다시 예약하기 URL
  reason?: string; // 취소 사유 (선택)
}

export function renderBookingCancelledEmail(data: BookingCancelledData): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `[다온신타로] 예약이 취소되었습니다 · ${data.bookingDate} ${data.bookingTime}`;

  const detailRows = [
    { label: "타로마스터", value: data.tarotistName },
    { label: "취소된 일시", value: `${data.bookingDate} · ${data.bookingTime}` },
    { label: "상담 시간", value: `${data.durationMin}분` },
    { label: "예약 번호", value: data.bookingId },
  ];

  if (typeof data.refundAmount === "number" && data.refundAmount > 0) {
    detailRows.push({
      label: "환불 예정 금액",
      value: `${data.refundAmount.toLocaleString("ko-KR")}원`,
    });
  }

  if (data.reason) {
    detailRows.push({ label: "취소 사유", value: data.reason });
  }

  const html = baseLayout({
    preheader: `${data.bookingDate} ${data.bookingTime} 예약이 취소되었습니다.`,
    title: "예약이 취소되었습니다",
    accentLabel: "BOOKING CANCELLED",
    intro: `${data.userName} 님, 안녕하세요.<br/>요청하신 예약이 정상적으로 취소되었습니다.<br/>다시 만나뵐 기회를 기다리겠습니다.`,
    noticeBanner:
      typeof data.refundAmount === "number" && data.refundAmount > 0
        ? {
            tone: "info",
            text: REFUND_TIMING_NOTICE,
          }
        : undefined,
    detailRows,
    cta: { label: "다시 예약하기", url: data.rebookUrl },
    footnote:
      "※ 취소하지 않으셨다면 즉시 고객센터로 문의해 주세요. 본인 확인 후 신속히 도와드리겠습니다.",
  });

  const text = [
    `[다온신타로] 예약 취소 안내`,
    ``,
    `${data.userName} 님, 예약이 취소되었습니다.`,
    ``,
    `· 타로마스터: ${data.tarotistName}`,
    `· 취소된 일시: ${data.bookingDate} ${data.bookingTime}`,
    `· 상담 시간: ${data.durationMin}분`,
    `· 예약 번호: ${data.bookingId}`,
    typeof data.refundAmount === "number" && data.refundAmount > 0
      ? `· 환불 예정 금액: ${data.refundAmount.toLocaleString("ko-KR")}원. ${REFUND_TIMING_NOTICE}`
      : "",
    data.reason ? `· 취소 사유: ${data.reason}` : "",
    ``,
    `다시 예약하기: ${data.rebookUrl}`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}
