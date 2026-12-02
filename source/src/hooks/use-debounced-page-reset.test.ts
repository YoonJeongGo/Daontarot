import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDebouncedPageReset } from "./use-debounced-page-reset";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useDebouncedPageReset", () => {
  it("does not call reset while page is already 1", () => {
    const reset = vi.fn();
    renderHook(() => useDebouncedPageReset({ page: 1, reset, deps: ["a"], delay: 300 }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(reset).not.toHaveBeenCalled();
  });

  it("calls reset once after the debounce delay", () => {
    const reset = vi.fn();
    renderHook(() => useDebouncedPageReset({ page: 3, reset, deps: ["a"], delay: 300 }));
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(reset).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending reset when deps change before the delay elapses (stale prevention)", () => {
    const reset = vi.fn();
    const { rerender } = renderHook(
      ({ dep }: { dep: string }) =>
        useDebouncedPageReset({ page: 3, reset, deps: [dep], delay: 300 }),
      { initialProps: { dep: "a" } },
    );
    act(() => {
      vi.advanceTimersByTime(200);
    });
    rerender({ dep: "b" });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    // First timer would have fired at 400ms — must be cancelled.
    expect(reset).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    // Second timer fires 300ms after rerender.
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("does not fire the stale callback even if its timer id somehow resolves after cleanup", () => {
    // Simulate a pathological setTimeout that ignores clearTimeout — the
    // `cancelled` flag inside the effect must still prevent the stale call.
    const timers: Array<() => void> = [];
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((fn: () => void) => {
      timers.push(fn);
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    (globalThis as unknown as { clearTimeout: typeof clearTimeout }).clearTimeout =
      (() => {}) as typeof clearTimeout;

    try {
      const reset = vi.fn();
      const { rerender } = renderHook(
        ({ dep }: { dep: string }) =>
          useDebouncedPageReset({ page: 3, reset, deps: [dep], delay: 300 }),
        { initialProps: { dep: "a" } },
      );
      rerender({ dep: "b" });
      // Fire the FIRST (stale) timer; cancelled flag must block reset.
      timers[0]?.();
      expect(reset).not.toHaveBeenCalled();
      // Fire the SECOND (current) timer; reset should run.
      timers[1]?.();
      expect(reset).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  it("respects a custom delay", () => {
    const reset = vi.fn();
    renderHook(() => useDebouncedPageReset({ page: 2, reset, deps: ["x"], delay: 1000 }));
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(reset).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
