import { escapeCsvCell, escapeExportHtml, openSafePrintPreview } from "@/lib/export-safety";

import { WEEKDAY_LABELS } from "@/lib/format-booking-date";
import type { SchedulePreviewSlot } from "@/lib/schedule-preview";
import {
  formatYMD,
  matchesSlot,
  STATUS_LABEL,
  type BookingInfo,
  type CalendarFilters,
} from "@/lib/teacher-calendar";

export type ExportColKey = "date" | "dayName" | "time" | "duration" | "status" | "depositor";
export const EXPORT_COLUMNS: {
  key: ExportColKey;
  label: string;
  width: { p: string; l: string };
}[] = [
  { key: "date", label: "날짜", width: { p: "16%", l: "12%" } },
  { key: "dayName", label: "요일", width: { p: "7%", l: "7%" } },
  { key: "time", label: "시간", width: { p: "10%", l: "10%" } },
  { key: "duration", label: "소요(분)", width: { p: "9%", l: "9%" } },
  { key: "status", label: "상태", width: { p: "18%", l: "14%" } },
  { key: "depositor", label: "예약자", width: { p: "auto", l: "auto" } },
];
export type ExportRow = {
  date: string;
  dayName: string;
  time: string;
  duration: number;
  status: string; // 한글 라벨
  rawStatus: string; // "__available__" 또는 booking raw status
  depositor: string;
};

export function buildCalendarRows(
  date: Date,
  slots: SchedulePreviewSlot[],
  bookingMap: Map<string, BookingInfo>,
): ExportRow[] {
  const dow = date.getDay();
  const ymd = formatYMD(date);
  const dName = WEEKDAY_LABELS[dow];
  const slotRows: ExportRow[] = slots.map((slot) => {
    const b = slot.booking;
    return {
      date: ymd,
      dayName: dName,
      time: slot.time,
      duration: slot.duration,
      status: b
        ? (STATUS_LABEL[b.status] ?? (b.status === "occupied" ? "점유" : b.status))
        : slot.past
          ? "지난 시간"
          : "가용",
      rawStatus: b ? b.status : slot.past ? "__past__" : "__available__",
      depositor: b?.depositor_name ?? "",
    };
  });
  // 가용시간 밖 예약도 포함
  const slotTimes = new Set(slotRows.map((r) => r.time));
  const extraBookings: ExportRow[] = [];
  bookingMap.forEach((info, key) => {
    const [d, t] = key.split(" ");
    if (d === ymd && !slotTimes.has(t)) {
      extraBookings.push({
        date: ymd,
        dayName: dName,
        time: t,
        duration: info.duration_min,
        status: STATUS_LABEL[info.status] ?? info.status,
        rawStatus: info.status,
        depositor: info.depositor_name ?? "",
      });
    }
  });
  return [...slotRows, ...extraBookings].sort((a, b) => a.time.localeCompare(b.time));
}

export function filterCalendarRows(rows: ExportRow[], filters: CalendarFilters) {
  return rows.filter((row) => {
    const available = row.rawStatus === "__available__";
    const booking = available ? null : { status: row.rawStatus, depositor_name: row.depositor };
    return matchesSlot(row.time, available, booking, filters);
  });
}

export function downloadCSV(
  filename: string,
  rowsToExport: ExportRow[],
  exportCols: ReadonlySet<ExportColKey>,
) {
  const cols = EXPORT_COLUMNS.filter((c) => exportCols.has(c.key));
  const header = cols.map((c) => c.label);
  const lines = [
    header.map(escapeCsvCell).join(","),
    ...rowsToExport.map((r) => cols.map((c) => escapeCsvCell(r[c.key] ?? "")).join(",")),
  ];
  // BOM for Excel Hangul
  const content = "\uFEFF" + lines.join("\n");
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return content;
}

export function openPDF(
  title: string,
  rowsToExport: ExportRow[],
  orientation: "portrait" | "landscape",
  w: Window,
  exportCols: ReadonlySet<ExportColKey>,
) {
  const cols = EXPORT_COLUMNS.filter((c) => exportCols.has(c.key));
  const cellVal = (r: ExportRow, k: ExportColKey) => {
    const v = r[k];
    if (k === "depositor") return escapeExportHtml(r.depositor || "—");
    return escapeExportHtml(v);
  };
  const rowsHtml = rowsToExport
    .map((r) => `<tr>${cols.map((c) => `<td>${cellVal(r, c.key)}</td>`).join("")}</tr>`)
    .join("");
  const colgroupHtml = cols
    .map((c) => `<col style="width:${orientation === "landscape" ? c.width.l : c.width.p}">`)
    .join("");
  const theadHtml = cols.map((c) => `<th>${escapeExportHtml(c.label)}</th>`).join("");
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escapeExportHtml(title)}</title>
<style>
  @page{size:A4 ${orientation};margin:12mm}
  body{font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;padding:24px;color:#111}
  h1{font-size:16px;margin:0 0 4px}
  .meta{font-size:11px;color:#666;margin-bottom:12px}
  table{width:100%;border-collapse:collapse;font-size:${orientation === "landscape" ? "10.5px" : "11.5px"};table-layout:fixed}
  th,td{border:1px solid #ddd;padding:5px 6px;text-align:left;word-break:break-word;vertical-align:top}
  th{background:#f5f5f5}
  /* 자동 페이지 분할: 행은 페이지 사이에서 잘리지 않게, 헤더는 매 페이지 반복 */
  thead{display:table-header-group}
  tfoot{display:table-footer-group}
  tr,td,th{page-break-inside:avoid;break-inside:avoid}
  @media print{
    body{padding:0}
    .no-print{display:none}
  }
</style></head><body>
<h1>${escapeExportHtml(title)}</h1>
<div class="meta">생성일: ${new Date().toLocaleString("ko-KR")} · 총 ${rowsToExport.length}건</div>
<table>
<colgroup>${colgroupHtml}</colgroup>
<thead><tr>${theadHtml}</tr></thead>
<tbody>${rowsHtml || `<tr><td colspan="${cols.length}" style="text-align:center;color:#888;padding:24px">데이터가 없습니다</td></tr>`}</tbody></table>
<div class="no-print" style="margin-top:16px;font-size:12px;color:#666">
  방향: ${orientation === "landscape" ? "가로" : "세로"} ·
</div>
</body></html>`;
  openSafePrintPreview(html, w);
  return html;
}

export function summarizeFilters({
  depositorSearch,
  availableOnly,
  statusFilter,
  timeFrom,
  timeTo,
}: CalendarFilters) {
  const parts: string[] = [];
  const q = depositorSearch.trim();
  if (q) parts.push(`예약자: "${q}"`);
  if (availableOnly) parts.push("가용만");
  else if (statusFilter && statusFilter.size > 0) {
    parts.push(
      `상태: ${Array.from(statusFilter)
        .map((s) => STATUS_LABEL[s] ?? s)
        .join("/")}`,
    );
  }
  if (timeFrom || timeTo) {
    parts.push(`시간대: ${timeFrom || "처음"}~${timeTo || "끝"}`);
  }
  return parts.join(" · ");
}

export type ExportFailure = {
  kind: ExportFailKind;
  reason: string;
  format: "csv" | "pdf";
};
// 기간 내보내기 실패 원인 분류 및 상세 도움말
export type ExportFailKind = "popup" | "daily" | "network" | "empty" | "unknown";

export const EXPORT_HELP: Record<
  ExportFailKind,
  {
    title: string;
    summary: string;
    steps: string[];
    docHref?: string;
    allowRetry: boolean;
  }
> = {
  popup: {
    title: "팝업 차단으로 PDF 창을 열 수 없습니다",
    summary: "브라우저가 새 창 열기를 차단했기 때문에 PDF 미리보기 창이 표시되지 않았습니다.",
    steps: [
      "주소창 오른쪽의 팝업 차단 아이콘을 클릭하고 이 사이트에 대해 '항상 허용'을 선택하세요.",
      "Safari: 설정 › 웹사이트 › 팝업 윈도우에서 이 사이트를 '허용'으로 변경하세요.",
      "Chrome: 설정 › 개인정보 및 보안 › 사이트 설정 › 팝업 및 리디렉션에서 이 사이트를 허용하세요.",
      "팝업을 허용한 후 다시 'PDF 내보내기' 버튼을 눌러 주세요.",
    ],
    allowRetry: true,
  },
  daily: {
    title: "일부 일자의 데이터 처리 중 오류가 발생했습니다",
    summary:
      "선택한 기간 중 특정 날짜의 예약/시간대 데이터를 변환하는 과정에서 오류가 발생했습니다.",
    steps: [
      "토스트에 표시된 일자(YYYY-MM-DD)의 예약 목록을 확인해 잘못된 데이터가 없는지 점검하세요.",
      "기간을 좁혀(예: 7일) 다시 내보내 어떤 날짜에서 오류가 재발하는지 좁혀 보세요.",
      "필터(예약자/상태/시간대)를 단순화해서 다시 시도해 주세요.",
      "문제가 반복되면 해당 일자의 시간을 그대로 캡처해 고객 지원팀에 전달해 주세요.",
    ],
    allowRetry: true,
  },
  network: {
    title: "네트워크 또는 서버 오류로 내보내기에 실패했습니다",
    summary: "데이터를 불러오는 중 네트워크 연결이 끊기거나 서버가 일시적으로 응답하지 않았습니다.",
    steps: [
      "인터넷 연결 상태(Wi-Fi/모바일)를 확인하세요.",
      "VPN/사내 프록시를 사용 중이라면 일시적으로 해제 후 다시 시도해 주세요.",
      "잠시(약 1분) 기다린 뒤 '재시도' 버튼을 눌러 주세요.",
      "문제가 5분 이상 지속되면 서비스 상태 페이지를 확인하거나 고객 지원팀에 문의해 주세요.",
    ],
    allowRetry: true,
  },
  empty: {
    title: "조건에 맞는 일정이 없습니다",
    summary: "선택한 기간과 필터 조건을 모두 만족하는 일정이 없어 파일을 생성하지 않았습니다.",
    steps: [
      "기간(시작일~종료일)을 더 넓혀 주세요.",
      "예약자 검색어를 비우거나 일부만 입력해 보세요.",
      "'상태' 필터를 '전체'로, 시간대 필터를 해제한 후 다시 시도해 주세요.",
    ],
    allowRetry: false,
  },
  unknown: {
    title: "알 수 없는 오류로 내보내기에 실패했습니다",
    summary: "분류되지 않은 오류가 발생했습니다. 토스트의 원인 메시지를 함께 확인해 주세요.",
    steps: [
      "페이지를 새로고침한 뒤 다시 시도해 주세요.",
      "다른 브라우저(Chrome/Safari)에서 동일한 오류가 발생하는지 확인해 주세요.",
      "원인 메시지를 캡처해 고객 지원팀에 전달해 주세요.",
    ],
    allowRetry: true,
  },
};

export const classifyExportError = (reason: string, explicit?: ExportFailKind): ExportFailKind => {
  if (explicit) return explicit;
  const r = reason.toLowerCase();
  if (r.includes("팝업") || r.includes("popup") || r.includes("pdf 창")) return "popup";
  if (
    r.includes("networkerror") ||
    r.includes("failed to fetch") ||
    r.includes("network") ||
    r.includes("timeout") ||
    r.includes("타임아웃") ||
    r.includes("503") ||
    r.includes("502") ||
    r.includes("500") ||
    r.includes("서버") ||
    r.includes("service_unavailable")
  ) {
    return "network";
  }
  if (reason.includes("처리 중 오류")) return "daily";
  return "unknown";
};
