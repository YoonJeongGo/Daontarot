import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * 브라우저별 시각 회귀 — /consult 의 "운영시간 요약" 카드가
 * Chrome / Safari / Firefox 에서 동일한 DOM/클래스로 렌더링되는지 검증.
 *
 * 단위 테스트 환경(jsdom)은 실제 다중 엔진 렌더러가 아니므로, 시각 회귀의
 * 보호 단위는 "브라우저별 분기 코드가 존재하지 않음" 이다:
 *   - navigator.userAgent 를 각 브라우저로 스텁한 뒤 동일 입력을 마운트한다.
 *   - 세 브라우저 모두 DOM/className 스냅샷이 동일해야 한다.
 *   - 또한 디자인 시스템이 토큰(oklch) 기반이고 표준 속성만 사용하므로,
 *     벤더 프리픽스 (`-webkit-`, `-moz-`) 클래스가 마크업에 등장하지 않아야 한다
 *     (tailwind4-gotchas — 수기 프리픽스는 빌드에서 표준 속성을 삭제시킨다).
 */

const tarotistFixture = {
  id: "t-1",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

const FIXED_NOW = new Date("2026-06-03T12:00:00Z");
const SELECTED_DATE = "2026-06-03"; // KST 수요일 (dow=3)
const AVAILABILITY = [
  { day_of_week: 3, start_time: "10:00", end_time: "12:00", slot_duration_min: 30 },
  { day_of_week: 3, start_time: "14:00", end_time: "16:00", slot_duration_min: 60 },
];

const UA = {
  chrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  safari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.4; rv:125.0) Gecko/20100101 Firefox/125.0",
} as const;

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", {
    value: ua,
    configurable: true,
  });
}

async function mountConsult() {
  cleanup();
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: { list: [tarotistFixture] },
      tarotist_availability: { list: AVAILABILITY },
    }),
  });
  const mod = await import("./consult");
  render(
    <mod.ConsultPage
      initialSelectedDate={SELECTED_DATE}
      initialSelectedTarotistId={tarotistFixture.id}
    />,
  );
  await screen.findByTestId("consult-business-hours-summary", undefined, {
    timeout: 3000,
  });
}

function normalize(html: string): string {
  return html
    .replace(/\sid="radix-[^"]+"/g, "")
    .replace(/\saria-controls="radix-[^"]+"/g, "")
    .replace(/\saria-labelledby="radix-[^"]+"/g, "");
}

function summaryMarkup(): string {
  return normalize(screen.getByTestId("consult-business-hours-summary").outerHTML);
}

describe("/consult — business hours summary cross-browser visual regression", () => {
  const originalUA = window.navigator.userAgent;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    setUserAgent(originalUA);
    cleanup();
  });

  it("renders identical markup in Chrome", async () => {
    setUserAgent(UA.chrome);
    await mountConsult();
    const html = summaryMarkup();
    expect(html).toContain("10:00–12:00");
    expect(html).toContain("14:00–16:00");
    expect(html).toMatchSnapshot();
  });

  it("renders identical markup in Safari", async () => {
    setUserAgent(UA.safari);
    await mountConsult();
    expect(summaryMarkup()).toMatchSnapshot();
  });

  it("renders identical markup in Firefox", async () => {
    setUserAgent(UA.firefox);
    await mountConsult();
    expect(summaryMarkup()).toMatchSnapshot();
  });

  it("Chrome === Safari === Firefox markup (no UA-conditional branches)", async () => {
    setUserAgent(UA.chrome);
    await mountConsult();
    const chromeHtml = summaryMarkup();

    cleanup();
    setUserAgent(UA.safari);
    await mountConsult();
    const safariHtml = summaryMarkup();

    cleanup();
    setUserAgent(UA.firefox);
    await mountConsult();
    const firefoxHtml = summaryMarkup();

    expect(safariHtml).toBe(chromeHtml);
    expect(firefoxHtml).toBe(chromeHtml);
  });

  it("emits no hand-written vendor prefixes that would break in production builds", async () => {
    // tailwind4-gotchas: 수기 `-webkit-` / `-moz-` 클래스는 Lightning CSS 가
    // 같은 값의 표준 속성을 삭제시키므로 시각 회귀로 이어진다.
    // 운영시간 요약 마크업/클래스에는 등장하지 않아야 한다.
    setUserAgent(UA.chrome);
    await mountConsult();
    const html = summaryMarkup();
    expect(html).not.toMatch(/-webkit-/);
    expect(html).not.toMatch(/-moz-/);
    expect(html).not.toMatch(/-ms-/);
  });
});
