/**
 * 다온신타로 - 예약 확정 이메일 템플릿
 * 브랜드 컬러: 다크(#0B0B12) + 골드(#D4AF7A)
 */

export interface BookingConfirmedData {
  userName: string;
  tarotistName: string;
  bookingDate: string; // 예: "2026년 5월 3일 (토)"
  bookingTime: string; // 예: "오후 7:00"
  durationMin: number;
  price: number;
  bookingId: string;
  manageUrl: string; // 예약 관리 페이지 URL
}

export function renderBookingConfirmedEmail(data: BookingConfirmedData): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `[다온신타로] 예약이 확정되었습니다 · ${data.bookingDate} ${data.bookingTime}`;

  const html = baseLayout({
    preheader: `${data.tarotistName} 타로마스터와의 상담이 확정되었습니다.`,
    title: "예약이 확정되었습니다",
    accentLabel: "BOOKING CONFIRMED",
    intro: `${data.userName} 님, 안녕하세요.<br/>요청해 주신 타로 상담 예약이 정상적으로 확정되었습니다. 약속된 시간에 차분한 마음으로 만나뵙겠습니다.`,
    detailRows: [
      { label: "타로마스터", value: data.tarotistName },
      { label: "예약 일시", value: `${data.bookingDate} · ${data.bookingTime}` },
      { label: "상담 시간", value: `${data.durationMin}분` },
      { label: "결제 금액", value: `${data.price.toLocaleString("ko-KR")}원` },
      { label: "예약 번호", value: data.bookingId },
    ],
    cta: { label: "예약 내역 보기", url: data.manageUrl },
    footnote: "※ 예약 변경 또는 취소는 상담 24시간 전까지 마이페이지에서 가능합니다.",
  });

  const text = [
    `[다온신타로] 예약 확정 안내`,
    ``,
    `${data.userName} 님, 타로 상담 예약이 확정되었습니다.`,
    ``,
    `· 타로마스터: ${data.tarotistName}`,
    `· 일시: ${data.bookingDate} ${data.bookingTime}`,
    `· 시간: ${data.durationMin}분`,
    `· 금액: ${data.price.toLocaleString("ko-KR")}원`,
    `· 예약 번호: ${data.bookingId}`,
    ``,
    `예약 내역 확인: ${data.manageUrl}`,
  ].join("\n");

  return { subject, html, text };
}

// ===== 공유 레이아웃 =====
import { baseLayout } from "./_layout";
