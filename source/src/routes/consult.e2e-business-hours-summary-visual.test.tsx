import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

/**
 * 시각 회귀(Visual regression) — /consult 의 "운영시간 요약" 카드가
 *
 *   (a) 모바일 뷰포트 (375x812, matchMedia(max-width: 767px) === true)
 *   (b) 다크 모드 (html.dark 클래스)
 *
 * 양쪽 조합에서 실제 화면과 동일한 DOM/클래스 구조로 렌더링되는지
 * 스냅샷으로 고정한다. jsdom 은 픽셀 렌더링이 없으므로 시각 회귀의
 * 보호 단위는 "각 칩의 testid / 텍스트 / Tailwind 토큰 클래스" 이다 —
 * gold 강조 토큰 (`border-gold/30 bg-gold/10 text-gold`) 이나 래퍼의
 * flex-wrap 레이아웃이 회귀로 떨어지면 스냅샷 diff 로 잡힌다.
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

function setMobileViewport() {
  // matchMedia 를 모바일 분기로 강제: useIsMobile 등 (max-width: 767px) 쿼리가 true 가 됨.
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: /max-width:\s*7\d\dpx/.test(query),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  Object.defineProperty(window, "innerWidth", { value: 375, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 812, configurable: true });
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
  // React 가 주입하는 동적 id/aria 등을 제거해 스냅샷을 안정화한다.
  return html
    .replace(/\sdata-reactroot=""/g, "")
    .replace(/\sid="radix-[^"]+"/g, "")
    .replace(/\saria-controls="radix-[^"]+"/g, "")
    .replace(/\saria-labelledby="radix-[^"]+"/g, "");
}

function summaryMarkup(): string {
  const el = screen.getByTestId("consult-business-hours-summary");
  return normalize(el.outerHTML);
}

describe("/consult — business hours summary visual regression (mobile + dark)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
    setMobileViewport();
    document.documentElement.classList.remove("dark");
  });
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.classList.remove("dark");
    cleanup();
  });

  it("renders identically in mobile + light", async () => {
    await mountConsult();
    const html = summaryMarkup();
    // gold 강조 토큰이 살아있는지 (시각 회귀의 핵심 가드)
    expect(html).toMatch(/border-gold\/30/);
    expect(html).toMatch(/bg-gold\/10/);
    expect(html).toMatch(/text-gold/);
    // flex-wrap 컨테이너가 유지되는지
    expect(html).toMatch(/flex-wrap/);
    // 합쳐진 두 구간이 그대로 노출되는지
    expect(html).toContain("10:00–12:00");
    expect(html).toContain("14:00–16:00");
    expect(html).toMatchSnapshot();
  });

  it("renders identically in mobile + dark mode (html.dark)", async () => {
    document.documentElement.classList.add("dark");
    await mountConsult();
    // 다크 모드는 토큰 기반(oklch)이라 동일 클래스가 그대로 적용되어야 한다.
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    const html = summaryMarkup();
    expect(html).toMatch(/border-gold\/30/);
    expect(html).toMatch(/bg-gold\/10/);
    expect(html).toMatch(/text-gold/);
    expect(html).toContain("10:00–12:00");
    expect(html).toContain("14:00–16:00");
    expect(html).toMatchSnapshot();
  });

  it("light and dark mobile DOM are structurally identical (token-driven theming)", async () => {
    // 라이트
    await mountConsult();
    const lightHtml = summaryMarkup();

    // 다크로 전환 후 재마운트
    cleanup();
    document.documentElement.classList.add("dark");
    await mountConsult();
    const darkHtml = summaryMarkup();

    // 디자인 시스템이 토큰 기반이므로 DOM/클래스는 동일해야 한다.
    // 다르다면 다크 모드 전용 하드코딩 색이 끼어든 회귀이다.
    expect(darkHtml).toBe(lightHtml);
  });

  it("empty-state summary renders the same in mobile + dark", async () => {
    cleanup();
    document.documentElement.classList.add("dark");
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient({
        tarotists: { list: [tarotistFixture] },
        tarotist_availability: { list: [] },
      }),
    });
    const mod = await import("./consult");
    render(
      <mod.ConsultPage
        initialSelectedDate={SELECTED_DATE}
        initialSelectedTarotistId={tarotistFixture.id}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("consult-business-hours-empty")).toBeInTheDocument();
    });
    const html = summaryMarkup();
    expect(html).toContain("등록된 운영시간이 없습니다");
    // 빈 상태에서는 gold 칩이 없어야 한다.
    expect(html).not.toMatch(/border-gold\/30/);
    expect(html).toMatchSnapshot();
  });
});
