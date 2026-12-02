import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCatalogVacationLoad } from "./use-catalog-vacation-load";
import type { CatalogVacation } from "./catalog-vacation";

const scheduled: CatalogVacation = {
  state: "scheduled",
  startsAt: "2026-11-06T00:00:10Z",
  endsAt: "2026-11-06T00:00:20Z",
  asOf: "2026-11-06T00:00:00Z",
  nextBoundary: "2026-11-06T00:00:10Z",
};
const none: CatalogVacation = {
  state: "none",
  startsAt: null,
  endsAt: null,
  asOf: scheduled.asOf,
  nextBoundary: null,
};
type Page = { owner?: string; items: { vacation?: CatalogVacation }[] };
const select = (data: Page) => data.items.map((item) => item.vacation);
const settle = () =>
  act(async () => {
    await Promise.resolve();
  });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("one server-boundary refresh per catalog query", () => {
  it("merges the existing home refresh interval with the boundary into one timer and retries failed reads", async () => {
    const far = {
      ...scheduled,
      startsAt: "2026-11-06T00:02:00Z",
      endsAt: "2026-11-06T00:03:00Z",
      nextBoundary: "2026-11-06T00:02:00Z",
    };
    const loader = vi
      .fn()
      .mockResolvedValueOnce({ items: [{ vacation: far }] })
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue({ items: [{ vacation: none }] });
    const { result } = renderHook(() =>
      useCatalogVacationLoad("home", true, loader, select, {
        preserveDataOnRefresh: true,
        refreshInterval: 60000,
      }),
    );
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeTruthy();
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(loader).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
  });
  it("refreshes a whole list once at its nearest server boundary and preserves result identity", async () => {
    const first: Page = {
      items: [
        { vacation: scheduled },
        {
          vacation: {
            ...scheduled,
            startsAt: "2026-11-06T00:00:15Z",
            nextBoundary: "2026-11-06T00:00:15Z",
          },
        },
      ],
    };
    const loader = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValue({ items: [{ vacation: none }] });
    const { result } = renderHook(() => useCatalogVacationLoad("list", true, loader, select));
    await settle();
    expect(result.current.data).toBe(first);
    expect(vi.getTimerCount()).toBe(1);
    vi.setSystemTime(new Date("2099-01-01T00:00:00Z"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9999);
    });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe(first); // No client-derived transition.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(result.current.data?.items[0].vacation?.state).toBe("none");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not retain a confirmed vacation or declare none when the boundary read fails", async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce({ items: [{ vacation: scheduled }] })
      .mockRejectedValue(new Error("private source failed"));
    const { result } = renderHook(() => useCatalogVacationLoad("list", true, loader, select));
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeTruthy();
    expect(result.current.error).not.toContain("private");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("discards an old search response after a refreshed publication read wins", async () => {
    let finish!: (value: Page) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Page>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue({ items: [{ vacation: none }] });
    const { result } = renderHook(() => useCatalogVacationLoad("list", true, loader, select));
    await settle();
    act(() => window.dispatchEvent(new Event("daon:community-changed")));
    await settle();
    expect(result.current.data?.items[0].vacation?.state).toBe("none");
    await act(async () => finish({ items: [{ vacation: scheduled }] }));
    expect(result.current.data?.items[0].vacation?.state).toBe("none");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("masks the prior actor immediately and ignores its late response and timer", async () => {
    let finish!: (value: Page) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Page>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue({ owner: "b", items: [{ vacation: none }] });
    const { result, rerender } = renderHook(
      ({ owner }) => useCatalogVacationLoad(owner, true, loader, select),
      { initialProps: { owner: "a" } },
    );
    await settle();
    rerender({ owner: "b" });
    expect(result.current.data).toBeNull();
    await settle();
    await act(async () => finish({ owner: "a", items: [{ vacation: scheduled }] }));
    expect(result.current.data?.owner).toBe("b");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("refreshes on focus and manual request; disabling cancels the scheduled read", async () => {
    const loader = vi.fn().mockResolvedValue({ items: [{ vacation: scheduled }] });
    const { result, rerender } = renderHook(
      ({ enabled }) => useCatalogVacationLoad("list", enabled, loader, select),
      { initialProps: { enabled: true } },
    );
    await settle();
    act(() => window.dispatchEvent(new Event("focus")));
    await settle();
    act(() => result.current.reload());
    await settle();
    expect(loader).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    rerender({ enabled: false });
    expect(result.current.data).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
