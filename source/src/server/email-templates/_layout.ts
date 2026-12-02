/**
 * 다온신타로 이메일 공통 레이아웃
 * - 다크 배경 + 골드 액센트
 * - 테이블 기반 (Gmail/Outlook/Apple Mail 호환)
 * - 600px 고정폭, 모바일 폴백
 */

export interface DetailRow {
  label: string;
  value: string;
}

export interface BaseLayoutOptions {
  preheader: string;
  title: string;
  accentLabel: string; // 상단 작은 라벨 (예: "BOOKING CONFIRMED")
  intro: string; // HTML 허용
  detailRows: DetailRow[];
  cta?: { label: string; url: string };
  footnote?: string;
  noticeBanner?: { tone: "info" | "warn" | "danger"; text: string };
}

const COLORS = {
  bg: "#0B0B12",
  surface: "#15151F",
  surfaceAlt: "#1C1C2A",
  border: "#2A2A3A",
  gold: "#D4AF7A",
  goldSoft: "#B8946A",
  text: "#E8E6F0",
  textMuted: "#9A98A8",
  textDim: "#6B6878",
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderNoticeBanner(b: BaseLayoutOptions["noticeBanner"]): string {
  if (!b) return "";
  const palette = {
    info: { bg: "#1A2030", border: "#2E4A6B", text: "#A7C4E8" },
    warn: { bg: "#2A2418", border: "#5A4626", text: "#E8C893" },
    danger: { bg: "#2A1818", border: "#5A2626", text: "#E89393" },
  }[b.tone];
  return `
    <tr>
      <td style="padding: 0 32px 24px 32px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
          style="background:${palette.bg};border:1px solid ${palette.border};border-radius:8px;">
          <tr>
            <td style="padding:14px 18px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.6;color:${palette.text};">
              ${b.text}
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

function renderDetails(rows: DetailRow[]): string {
  return rows
    .map(
      (r, i) => `
      <tr>
        <td style="padding:14px 18px;border-top:${i === 0 ? "0" : `1px solid ${COLORS.border}`};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;color:${COLORS.textMuted};letter-spacing:0.02em;width:35%;vertical-align:top;">
          ${escapeHtml(r.label)}
        </td>
        <td style="padding:14px 18px;border-top:${i === 0 ? "0" : `1px solid ${COLORS.border}`};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;color:${COLORS.text};font-weight:500;text-align:right;vertical-align:top;">
          ${escapeHtml(r.value)}
        </td>
      </tr>`,
    )
    .join("");
}

export function baseLayout(opts: BaseLayoutOptions): string {
  const cta = opts.cta
    ? `
      <tr>
        <td align="center" style="padding: 8px 32px 32px 32px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="border-radius:6px;background:${COLORS.gold};">
                <a href="${opts.cta.url}"
                  style="display:inline-block;padding:14px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;font-weight:600;color:${COLORS.bg};text-decoration:none;letter-spacing:0.02em;">
                  ${escapeHtml(opts.cta.label)}
                </a>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : "";

  const footnote = opts.footnote
    ? `
      <tr>
        <td style="padding: 0 32px 32px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;line-height:1.7;color:${COLORS.textDim};">
          ${opts.footnote}
        </td>
      </tr>`
    : "";

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="supported-color-schemes" content="dark" />
  <title>${escapeHtml(opts.title)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.bg};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
    ${escapeHtml(opts.preheader)}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
    style="background:${COLORS.bg};padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"
          style="max-width:600px;width:100%;background:${COLORS.surface};border:1px solid ${COLORS.border};border-radius:14px;overflow:hidden;">

          <!-- 헤더 -->
          <tr>
            <td align="center" style="padding:36px 32px 8px 32px;">
              <div style="font-family:'Times New Roman',Georgia,serif;font-size:22px;letter-spacing:0.32em;color:${COLORS.gold};font-weight:400;">
                DAON · SHIN TAROT
              </div>
              <div style="margin-top:6px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;letter-spacing:0.4em;color:${COLORS.textDim};">
                다온신타로
              </div>
            </td>
          </tr>

          <!-- 골드 디바이더 -->
          <tr>
            <td align="center" style="padding:24px 32px 0 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="width:24px;height:1px;background:${COLORS.goldSoft};opacity:0.5;font-size:0;line-height:0;">&nbsp;</td>
                  <td style="padding:0 10px;font-family:'Times New Roman',Georgia,serif;font-size:10px;letter-spacing:0.32em;color:${COLORS.gold};">✦</td>
                  <td style="width:24px;height:1px;background:${COLORS.goldSoft};opacity:0.5;font-size:0;line-height:0;">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 액센트 라벨 -->
          <tr>
            <td align="center" style="padding:20px 32px 0 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;letter-spacing:0.4em;color:${COLORS.gold};">
              ${escapeHtml(opts.accentLabel)}
            </td>
          </tr>

          <!-- 타이틀 -->
          <tr>
            <td align="center" style="padding:10px 32px 18px 32px;font-family:'Times New Roman',Georgia,serif;font-size:26px;line-height:1.3;color:${COLORS.text};font-weight:500;">
              ${escapeHtml(opts.title)}
            </td>
          </tr>

          <!-- 인트로 -->
          <tr>
            <td style="padding:0 32px 24px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.75;color:${COLORS.text};text-align:center;">
              ${opts.intro}
            </td>
          </tr>

          ${renderNoticeBanner(opts.noticeBanner)}

          <!-- 상세 카드 -->
          <tr>
            <td style="padding: 0 32px 24px 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
                style="background:${COLORS.surfaceAlt};border:1px solid ${COLORS.border};border-radius:10px;">
                ${renderDetails(opts.detailRows)}
              </table>
            </td>
          </tr>

          ${cta}
          ${footnote}

          <!-- 푸터 -->
          <tr>
            <td style="padding:24px 32px;border-top:1px solid ${COLORS.border};background:${COLORS.bg};">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="font-family:'Times New Roman',Georgia,serif;font-size:12px;letter-spacing:0.32em;color:${COLORS.gold};">
                    DAON · SHIN TAROT
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top:8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:11px;line-height:1.7;color:${COLORS.textDim};">
                    본 메일은 다온신타로 예약 알림 메일입니다.<br/>
                    수신을 원치 않으실 경우 마이페이지 &gt; 환경설정에서 알림을 끌 수 있습니다.
                  </td>
                </tr>
              </table>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
