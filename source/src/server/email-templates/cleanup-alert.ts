import { baseLayout } from "./_layout";

export interface CleanupAlertData {
  durationMs: number;
  thresholdMs: number;
  source: string;
  deletedProcessed: number;
  deletedFailed: number;
  processedCutoff: string;
  failedCutoff: string;
  occurredAt: string;
  dashboardUrl?: string;
}

function fmt(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}

export function renderCleanupAlertEmail(data: CleanupAlertData): {
  subject: string;
  html: string;
} {
  const subject = `[다온신타로] 웹훅 정리 지연 경고 — ${data.durationMs}ms`;
  const html = baseLayout({
    preheader: `정리 실행이 임계치(${data.thresholdMs}ms)를 초과했습니다.`,
    title: "정리 실행 지연 경고",
    accentLabel: "CLEANUP ALERT",
    intro: `결제 웹훅 이벤트 자동 정리 실행이 설정된 임계치를 초과했습니다.<br/>아래 실행 내역을 확인해 주세요.`,
    noticeBanner: {
      tone: "danger",
      text: `소요 시간 <strong>${data.durationMs}ms</strong> / 임계치 ${data.thresholdMs}ms`,
    },
    detailRows: [
      { label: "실행 시각", value: fmt(data.occurredAt) },
      { label: "실행 소스", value: data.source },
      { label: "삭제(처리됨)", value: `${data.deletedProcessed}건` },
      { label: "삭제(실패)", value: `${data.deletedFailed}건` },
      { label: "처리됨 기준 시각", value: fmt(data.processedCutoff) },
      { label: "실패 기준 시각", value: fmt(data.failedCutoff) },
    ],
    ...(data.dashboardUrl
      ? { cta: { label: "관리자 페이지에서 확인", url: data.dashboardUrl } }
      : {}),
    footnote:
      "이 메일은 관리자 경고 알림입니다. 수신 대상은 관리자 페이지의 경고 설정에서 변경할 수 있습니다.",
  });
  return { subject, html };
}
