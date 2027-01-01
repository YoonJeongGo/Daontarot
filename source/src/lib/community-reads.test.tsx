import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useForumLoad } from "./use-forum-load";
import { useQuestionsLoad } from "./use-questions-load";
import { questionError } from "./questions";
import { refreshCommunity } from "./use-community-load";

function deferredRead() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const [name, useLoad] of [
  ["forum", useForumLoad],
  ["question", useQuestionsLoad],
] as const) {
  it(
    name + " preserves an editor on refresh, then masks the old account and discards late data",
    async () => {
      const late = deferredRead();
      const next = deferredRead();
      const load = vi
        .fn<() => Promise<string>>()
        .mockResolvedValueOnce("draft A")
        .mockReturnValueOnce(late.promise)
        .mockReturnValueOnce(next.promise);
      const { result, rerender } = renderHook(
        ({ key, enabled }) => useLoad(key, enabled, load, false),
        { initialProps: { key: "a", enabled: true } },
      );
      await waitFor(() => expect(result.current.data).toBe("draft A"));
      await act(async () => result.current.reload());
      expect(result.current.loading).toBe(true);
      expect(result.current.data).toBe("draft A");
      rerender({ key: "b", enabled: true });
      expect(result.current.data).toBeNull();
      await act(async () => next.resolve("draft B"));
      await act(async () => late.resolve("old response"));
      expect(result.current.data).toBe("draft B");
      rerender({ key: "b", enabled: false });
      expect(result.current.data).toBeNull();
      expect(result.current.loading).toBe(false);
      expect(load).toHaveBeenCalledTimes(3);
    },
  );
}

it("keeps the question-specific safe notice while suppressing details of backend failures", async () => {
  const msg = questionError("QNA_NOT_FOUND");
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error(msg))
    .mockRejectedValueOnce(new Error("private.query"));
  const { result } = renderHook(() => useQuestionsLoad("detail", true, load, false));
  await waitFor(() => expect(result.current.error).toBe(msg));
  await act(async () => result.current.reload());
  expect(result.current.error).toBe("질문을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
});

it("notifies other readers while explicitly refreshing a reader with listening disabled", async () => {
  const first = vi.fn().mockResolvedValue("a");
  const second = vi.fn().mockResolvedValue("b");
  const { result, unmount } = renderHook(() => ({
    page: useQuestionsLoad("detail", true, first, false),
    list: useForumLoad("forum", true, second),
  }));
  await waitFor(() => expect(result.current.list.data).toBe("b"));
  await act(async () => refreshCommunity(result.current.page.reload));
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(2);
  unmount();
  window.dispatchEvent(new Event("daon:community-changed"));
  expect(second).toHaveBeenCalledTimes(2);
});

it("shares one tab channel, handles a remote change once, and closes the last subscription", async () => {
  const close = vi.fn();
  const post = vi.fn();
  const channels: Channel[] = [];
  class Channel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    postMessage = post;
    close = close;
    constructor() {
      channels.push(this);
    }
  }
  vi.stubGlobal("BroadcastChannel", Channel);
  const loadA = vi.fn().mockResolvedValue("a");
  const loadB = vi.fn().mockResolvedValue("b");
  const first = renderHook(() => useForumLoad("a", true, loadA));
  const second = renderHook(() => useQuestionsLoad("b", true, loadB));
  try {
    await waitFor(() => expect(second.result.current.data).toBe("b"));
    expect(channels).toHaveLength(1);
    await act(async () => refreshCommunity(first.result.current.reload));
    expect(post).toHaveBeenCalledExactlyOnceWith("changed");
    expect(loadA).toHaveBeenCalledTimes(2);
    expect(loadB).toHaveBeenCalledTimes(2);
    first.unmount();
    expect(close).not.toHaveBeenCalled();
    await act(async () =>
      channels[0].onmessage?.(new MessageEvent("message", { data: "changed" })),
    );
    expect(loadA).toHaveBeenCalledTimes(2);
    expect(loadB).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledTimes(1);
  } finally {
    first.unmount();
    second.unmount();
    vi.unstubAllGlobals();
  }
  expect(close).toHaveBeenCalledTimes(1);
});
