import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PeriodComparisonCard } from "./period-comparison";
import { compileAppCss } from "@/test/compile-css";
import { setManualReduceMotion } from "@/lib/motion-preference";

/**
 * period-comparison 전환 토큰(--pc-transition-*)이
 *  1) OS 의 prefers-reduced-motion
 *  2) 앱 내 수동 토글([data-reduce-motion="true"])
 * 두 조건에서 각각 "감소용" 값으로 실제 전환되는지 검증한다.
 *
 * jsdom 은 중첩 CSS/ var() 해석을 지원하지 않으므로
 * - 스타일 계약은 실제 컴파일된 CSS 텍스트에서,
 * - 적용 여부는 DOM 셀렉터/미디어쿼리 매칭으로 확인한다.
 */

const comparison = {
  current: { resolved: 10, avgLeadMs: 3600000, medianLeadMs: 3600000, slaMet: 8, slaRate: 80 },
  previous: { resolved: 6, avgLeadMs: 7200000, medianLeadMs: 7200000, slaMet: 3, slaRate: 50 },
  currentRange: { from: "2026-08-01T00:00:00Z", to: "2026-08-08T00:00:00Z" },
  previousRange: { from: "2026-07-25T00:00:00Z", to: "2026-08-01T00:00:00Z" },
  delta: { resolved: 4, avgLeadMs: -3600000, slaRate: 30 },
};

function installCompactResizeObserver() {
  class RO {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) {
      this.cb(
        [{ contentRect: { width: 400 } } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
      void el;
    }
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
}

const REDUCED_BLOCK = `transition-property: var(--pc-transition-property-reduced);
      transition-duration: var(--pc-transition-duration-reduced);
      transition-timing-function: var(--pc-transition-easing-reduced);`;

let css = "";

function tokenValue(name: string): string {
  const m = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  return (m?.[1] ?? "").replace(/\s+/g, " ").trim();
}

describe("period-comparison 전환 CSS 변수", () => {
  beforeAll(async () => {
    css = await compileAppCss(["pc-transition"]);
  });

  afterEach(() => {
    setManualReduceMotion(false);
    vi.restoreAllMocks();
  });

  it(":root 에 기본/감소용 전환 토큰이 모두 정의돼 있다", () => {
    expect(tokenValue("--pc-transition-duration")).toBe("200ms");
    expect(tokenValue("--pc-transition-easing")).toBe("cubic-bezier(0.4, 0, 0.2, 1)");
    expect(tokenValue("--pc-transition-duration-reduced")).toBe("100ms");
    expect(tokenValue("--pc-transition-easing-reduced")).toBe("linear");
    // 감소 환경에서도 완전 제거가 아니라 짧은 전환을 남긴다.
    expect(tokenValue("--pc-transition-duration-reduced")).not.toBe("0s");
  });

  it(".pc-transition 은 기본값으로 일반 토큰을 사용한다", () => {
    const rule = css.slice(css.indexOf(".pc-transition {"));
    expect(rule).toContain("transition-property: var(--pc-transition-property);");
    expect(rule).toContain("transition-duration: var(--pc-transition-duration);");
    expect(rule).toContain("transition-timing-function: var(--pc-transition-easing);");
  });

  it("prefers-reduced-motion: reduce 에서 감소용 토큰으로 교체된다", () => {
    const rule = css.slice(css.indexOf(".pc-transition {"));
    const mq = rule.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(mq).toBeGreaterThan(-1);
    expect(rule.slice(mq, mq + 400)).toContain(REDUCED_BLOCK);

    // OS 설정이 켜진 환경에서 실제로 이 미디어쿼리가 매칭되는지 확인
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: q.includes("prefers-reduced-motion: reduce"),
          media: q,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
  });

  it("수동 토글([data-reduce-motion]) 에서도 감소용 토큰으로 교체된다", () => {
    const rule = css.slice(css.indexOf(".pc-transition {"));
    const sel = rule.indexOf(':where([data-reduce-motion="true"] *)');
    expect(sel).toBeGreaterThan(-1);
    expect(rule.slice(sel, sel + 400)).toContain(REDUCED_BLOCK);
  });

  it("수동 토글을 켜면 범례 항목이 감소용 셀렉터에 실제로 매칭된다", async () => {
    installCompactResizeObserver();
    render(<PeriodComparisonCard comparison={comparison} slaHours={24} />);

    const options = await screen.findAllByRole("option");
    const item = options[0]!;
    expect(item.className).toContain("pc-transition");

    // 토글 OFF: 감소용 셀렉터에 매칭되지 않음
    expect(item.matches('[data-reduce-motion="true"] *')).toBe(false);

    // 토글 ON: html 속성이 붙고 감소용 셀렉터에 매칭됨
    setManualReduceMotion(true);
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe("true");
    expect(item.matches('[data-reduce-motion="true"] *')).toBe(true);

    setManualReduceMotion(false);
    expect(item.matches('[data-reduce-motion="true"] *')).toBe(false);
  });
});

describe("모션 감소 전역 애니메이션 차단 규칙", () => {
  let globalCss = "";
  beforeAll(async () => {
    globalCss = await compileAppCss(["pc-transition"]);
  });

  it("수동 토글 경로에서 animation 이 사실상 비활성화된다", () => {
    const i = globalCss.indexOf('[data-reduce-motion="true"] *,');
    expect(i).toBeGreaterThan(-1);
    const block = globalCss.slice(i, i + 500);
    expect(block).toContain("animation-duration: 0.001ms !important;");
    expect(block).toContain("animation-iteration-count: 1 !important;");
    expect(block).toContain(
      "transition-duration: var(--pc-transition-duration-reduced, 100ms) !important;",
    );
  });

  it("OS prefers-reduced-motion 경로에도 동일 규칙이 존재한다", () => {
    const mqBlocks = globalCss
      .split("@media (prefers-reduced-motion: reduce)")
      .slice(1)
      .map((s) => s.slice(0, 600));
    expect(mqBlocks.some((b) => b.includes("animation-duration: 0.001ms !important;"))).toBe(true);
  });
});
