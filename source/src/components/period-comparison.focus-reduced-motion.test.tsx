import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PeriodComparisonCard } from "./period-comparison";
import { REDUCE_MOTION_KEY, setManualReduceMotion } from "@/lib/motion-preference";

/**
 * 접근성(포커스) 회귀 테스트.
 * 모션 감소 상태에서 범례를 열고 닫을 때
 *  - 닫기 버튼 클릭 후 포커스가 "범례 보기" 토글로 복귀하고
 *  - Escape 로 닫아도 동일하게 복귀하며
 *  - 다시 열면 범례 리스트가 접근 가능한 상태로 유지되는지 확인한다.
 */

const comparison = {
  current: { resolved: 10, avgLeadMs: 3600000, medianLeadMs: 3600000, slaMet: 8, slaRate: 0.8 },
  previous: { resolved: 6, avgLeadMs: 7200000, medianLeadMs: 7200000, slaMet: 3, slaRate: 0.5 },
  currentRange: { from: "2026-08-01T00:00:00Z", to: "2026-08-08T00:00:00Z" },
  previousRange: { from: "2026-07-25T00:00:00Z", to: "2026-08-01T00:00:00Z" },
  delta: { resolved: 4, avgLeadMs: -3600000, slaRate: 0.3 },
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

describe("PeriodComparisonCard — 모션 감소 상태의 범례 포커스 유지", () => {
  beforeEach(() => {
    installCompactResizeObserver();
    window.localStorage.setItem(REDUCE_MOTION_KEY, "1");
    setManualReduceMotion(true);
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  });

  afterEach(() => {
    setManualReduceMotion(false);
    vi.restoreAllMocks();
  });

  it("닫기 버튼으로 닫으면 포커스가 범례 토글로 복귀한다", async () => {
    render(<PeriodComparisonCard comparison={comparison} slaHours={24} />);

    fireEvent.click(screen.getByRole("button", { name: "범례 닫기" }));

    const toggle = await screen.findByRole("button", { name: "범례 보기" });
    await waitFor(() => expect(toggle).toHaveFocus());
  });

  it("Escape 로 닫아도 포커스가 범례 토글로 복귀한다", async () => {
    render(<PeriodComparisonCard comparison={comparison} slaHours={24} />);

    const region = screen.getByRole("region");
    fireEvent.keyDown(region, { key: "Escape" });

    const toggle = await screen.findByRole("button", { name: "범례 보기" });
    await waitFor(() => expect(toggle).toHaveFocus());
  });

  it("다시 열면 범례 리스트가 접근 가능한 상태로 복원된다", async () => {
    render(<PeriodComparisonCard comparison={comparison} slaHours={24} />);

    fireEvent.click(screen.getByRole("button", { name: "범례 닫기" }));
    const toggle = await screen.findByRole("button", { name: "범례 보기" });
    fireEvent.click(toggle);

    const listbox = await screen.findByRole("listbox");
    expect(listbox).toBeInTheDocument();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    // 열림 상태에서 토글 라벨이 다시 "범례 숨기기" 로 바뀐다.
    expect(screen.getByRole("button", { name: "범례 숨기기" })).toBeInTheDocument();
  });
});
