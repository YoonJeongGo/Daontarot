/**
 * 다온신타로 - 예약 변경 이메일 템플릿
 */
import { baseLayout } from "./_layout";

export interface BookingChangedData {
  userName: string;
  tarotistName: string;
  previousDate: string;
  previousTime: string;
  newDate: string;
  newTime: string;
  durationMin: number;
  bookingId: string;
  manageUrl: string;
}

export function renderBookingChangedEmail(data: BookingChangedData): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `[다온신타로] 예약이 변경되었습니다 · ${data.newDate} ${data.newTime}`;

  const html = baseLayout({
    preheader: `${data.previousDate} ${data.previousTime} → ${data.newDate} ${data.newTime}로 변경되었습니다.`,
    title: "예약이 변경되었습니다",
    accentLabel: "BOOKING UPDATED",
    intro: `${data.userName} 님, 안녕하세요.<br/>요청하신 일정으로 예약이 변경되었습니다. 새로운 일정을 다시 한 번 확인해 주세요.`,
    noticeBanner: {
      tone: "warn",
      text: `<strong style="color:#F0D9A8;">변경 전</strong>&nbsp;&nbsp;${data.previousDate} · ${data.previousTime}<br/><strong style="color:#F0D9A8;">변경 후</strong>&nbsp;&nbsp;${data.newDate} · ${data.newTime}`,
    },
    detailRows: [
      { label: "타로마스터", value: data.tarotistName },
      { label: "변경된 일시", value: `${data.newDate} · ${data.newTime}` },
      { label: "상담 시간", value: `${data.durationMin}분` },
      { label: "예약 번호", value: data.bookingId },
    ],
    cta: { label: "변경된 예약 확인", url: data.manageUrl },
    footnote:
      "※ 변경하지 않으셨다면 즉시 마이페이지에서 예약을 확인하시거나 고객센터로 문의해 주세요.",
  });

  const text = [
    `[다온신타로] 예약 변경 안내`,
    ``,
    `${data.userName} 님, 예약이 변경되었습니다.`,
    ``,
    `· 타로마스터: ${data.tarotistName}`,
    `· 변경 전: ${data.previousDate} ${data.previousTime}`,
    `· 변경 후: ${data.newDate} ${data.newTime}`,
    `· 상담 시간: ${data.durationMin}분`,
    `· 예약 번호: ${data.bookingId}`,
    ``,
    `예약 확인: ${data.manageUrl}`,
  ].join("\n");

  return { subject, html, text };
}
