import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PeriodComparisonCard } from "./period-comparison";
import { REDUCE_MOTION_KEY, setManualReduceMotion } from "@/lib/motion-preference";

/**
 * 수동 "애니메이션 줄이기" 토글이 켜졌을 때(OS 설정은 OFF),
 * 모바일 범례의 열기/닫기와 포커스 이동이 어색하지 않게 동작하는지 검증한다.
 * - 화면 밖 항목으로 이동할 때 smooth 가 아닌 즉시(auto) 스크롤
 * - 범례를 닫으면 포커스가 원래 토글 버튼으로 복귀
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
      // 모바일 폭으로 즉시 통지해 compact(외부 하단 범례) 모드로 전환시킨다.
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

describe("PeriodComparisonCard — 수동 애니메이션 끄기 토글", () => {
  let scrollSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    installCompactResizeObserver();
    // OS 설정은 OFF 로 두고, 앱 설정만 켠 상태를 만든다.
    window.localStorage.setItem(REDUCE_MOTION_KEY, "1");
    setManualReduceMotion(true);
    scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      top: 9999,
      bottom: 10099,
      left: 0,
      right: 100,
      width: 100,
      height: 100,
      x: 0,
      y: 9999,
      toJSON: () => ({}),
    } as DOMRect);
  });

  afterEach(() => {
    setManualReduceMotion(false);
    vi.restoreAllMocks();
  });

  it("html 에 data-reduce-motion 속성을 적용한다", () => {
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe("true");
  });

  it("범례 항목 이동 시 즉시 스크롤(auto)하고, 닫으면 포커스가 토글 버튼으로 복귀한다", async () => {
    render(<PeriodComparisonCard comparison={comparison} slaHours={24} />);

    const toggle = await screen.findByRole("button", { name: "범례 숨기기" });
    const options = await screen.findAllByRole("option");
    expect(options.length).toBeGreaterThan(1);

    fireEvent.keyDown(options[0]!, { key: "ArrowDown" });

    await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
    for (const [opts] of scrollSpy.mock.calls) {
      expect(opts).toMatchObject({ behavior: "auto" });
    }

    fireEvent.click(toggle);
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    expect(screen.queryByRole("option")).toBeNull();
  });
});
