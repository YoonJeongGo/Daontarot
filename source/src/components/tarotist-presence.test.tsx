import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  user: { id: "user-a" },
  load: vi.fn(),
  heartbeat: vi.fn(),
  end: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/lib/community.functions", () => ({
  getMyCommunityContextFn: mocks.load,
  heartbeatTarotistFn: mocks.heartbeat,
  endTarotistPresenceFn: mocks.end,
}));
import { TarotistPresence, TarotistPresenceTracker } from "./tarotist-presence";
import { stopCurrentTarotistPresence } from "@/lib/presence-lifecycle";
const tarotistId = "20000000-0000-4000-8000-000000000001";
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  mocks.user = { id: "user-a" };
  mocks.load.mockResolvedValue({ tarotistId, name: "합성 상담사" });
  mocks.heartbeat.mockImplementation(async ({ data }) => ({
    state: data.state,
    heartbeatSeconds: 60,
    expiresInSeconds: 180,
  }));
  mocks.end.mockResolvedValue({ ended: true });
});
afterEach(() => {
  vi.useRealTimers();
});
describe("counselor presence browser lifecycle with mocked caller RPC", () => {
  it("does not treat a raw unauthorized context as a counselor or retry immediately", async () => {
    mocks.load.mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const rendered = render(<TarotistPresenceTracker />);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.heartbeat).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(mocks.load).toHaveBeenCalledTimes(2);
    rendered.unmount();
  });
  it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    "uses bounded failure retry for malformed heartbeat interval %s",
    async (heartbeatSeconds) => {
      mocks.heartbeat.mockResolvedValue({ state: "online", heartbeatSeconds });
      const rendered = render(
        <>
          <TarotistPresenceTracker />
          <TarotistPresence tarotistId={tarotistId} />
        </>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole("status")).toHaveTextContent("확인하지 못했습니다");
      const initialCalls = mocks.heartbeat.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(59_000);
      });
      expect(mocks.heartbeat).toHaveBeenCalledTimes(initialCalls);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(mocks.heartbeat).toHaveBeenCalledTimes(initialCalls + 1);
      rendered.unmount();
    },
  );
  it("keeps ordinary customers out of presence sessions", async () => {
    mocks.load.mockResolvedValue(null);
    const rendered = render(<TarotistPresenceTracker />);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.heartbeat).not.toHaveBeenCalled();
    rendered.unmount();
  });
  it("heartbeats once per minute, marks background away, and shows unknown on failure", async () => {
    const rendered = render(
      <>
        <TarotistPresenceTracker />
        <TarotistPresence tarotistId={tarotistId} />
      </>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent("접속 중");
    const firstCount = mocks.heartbeat.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(mocks.heartbeat).toHaveBeenCalledTimes(firstCount);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(mocks.heartbeat).toHaveBeenCalledTimes(firstCount + 1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    expect(screen.getByRole("status")).toHaveTextContent("자리 비움");
    mocks.heartbeat.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "접속 상태 다시 확인" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("확인하지 못했습니다");
    rendered.unmount();
  });
  it("ends the exact browser session before logout and ignores a late heartbeat", async () => {
    let finish!: (value: {
      state: "online";
      heartbeatSeconds: number;
      expiresInSeconds: number;
    }) => void;
    mocks.heartbeat.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const rendered = render(
      <>
        <TarotistPresenceTracker />
        <TarotistPresence tarotistId={tarotistId} />
      </>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const sessionId = mocks.heartbeat.mock.calls[0][0].data.sessionId;
    await act(async () => {
      await stopCurrentTarotistPresence();
    });
    expect(mocks.end).toHaveBeenCalledWith({ data: { sessionId } });
    await act(async () => {
      finish({ state: "online", heartbeatSeconds: 60, expiresInSeconds: 180 });
    });
    expect(screen.getByRole("status")).toHaveTextContent("오프라인");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });
  it("starts a new session after returning from the browser back-forward cache", async () => {
    const rendered = render(<TarotistPresenceTracker />);
    await act(async () => {
      await Promise.resolve();
    });
    const first = mocks.heartbeat.mock.calls[0][0].data.sessionId;
    await act(async () => {
      fireEvent(window, new Event("pagehide"));
    });
    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", { value: true });
    await act(async () => {
      fireEvent(window, restored);
    });
    expect(mocks.end).toHaveBeenCalledWith({ data: { sessionId: first } });
    expect(mocks.heartbeat.mock.calls.at(-1)?.[0].data.sessionId).not.toBe(first);
    rendered.unmount();
  });
});
