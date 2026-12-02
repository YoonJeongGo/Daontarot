import { useEffect, useState } from "react";

export type BcDebugEntry = {
  id: string;
  ts: number;
  tabId: string;
  direction: "send" | "recv";
  source: string; // e.g. "bell", "mypage"
  channel: string;
  payload: unknown;
};

const MAX = 50;
const buffer: BcDebugEntry[] = [];
const listeners = new Set<(entries: BcDebugEntry[]) => void>();

// Stable per-tab id (sessionStorage is per-tab in browsers)
function getTabId(): string {
  if (typeof window === "undefined") return "ssr";
  try {
    let id = sessionStorage.getItem("bc-debug-tab-id");
    if (!id) {
      id = Math.random().toString(36).slice(2, 7);
      sessionStorage.setItem("bc-debug-tab-id", id);
    }
    return id;
  } catch {
    return "tab";
  }
}

export function logBc(
  direction: "send" | "recv",
  source: string,
  channel: string,
  payload: unknown,
) {
  const entry: BcDebugEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: Date.now(),
    tabId: getTabId(),
    direction,
    source,
    channel,
    payload,
  };
  buffer.unshift(entry);
  if (buffer.length > MAX) buffer.length = MAX;
  listeners.forEach((l) => l([...buffer]));
}

export function useBcDebugLog() {
  const [entries, setEntries] = useState<BcDebugEntry[]>(() => [...buffer]);
  useEffect(() => {
    listeners.add(setEntries);
    return () => {
      listeners.delete(setEntries);
    };
  }, []);
  return { entries, tabId: getTabId() };
}

export function clearBcDebugLog() {
  buffer.length = 0;
  listeners.forEach((l) => l([]));
}

export function sendPing(channel: string): Promise<{ tabIds: string[]; elapsed: number }> {
  return new Promise((resolve) => {
    const tabId = getTabId();
    const pingMsg = { type: "ping" as const, tabId, ts: Date.now() };
    const seen = new Set<string>();
    let bc: BroadcastChannel | null = null;
    const start = Date.now();

    const cleanup = () => {
      if (bc) {
        bc.onmessage = null;
        bc.close();
        bc = null;
      }
    };

    try {
      bc = new BroadcastChannel(channel);
      bc.onmessage = (e) => {
        const data = e.data as { type?: string; tabId?: string; replyingTo?: string } | null;
        if (data?.type === "pong" && data.tabId && data.replyingTo === tabId) {
          seen.add(data.tabId);
        }
      };
      bc.postMessage(pingMsg);
      logBc("send", "bc-debug:ping", channel, pingMsg);
    } catch {
      cleanup();
      resolve({ tabIds: [], elapsed: 0 });
      return;
    }

    setTimeout(() => {
      cleanup();
      resolve({ tabIds: Array.from(seen), elapsed: Date.now() - start });
    }, 2000);
  });
}

export function useBcPingResponder(channel: string) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel(channel);
      bc.onmessage = (e) => {
        const data = e.data as { type?: string; tabId?: string } | null;
        if (data?.type === "ping" && data.tabId) {
          const pong = {
            type: "pong" as const,
            tabId: getTabId(),
            replyingTo: data.tabId,
            ts: Date.now(),
          };
          bc?.postMessage(pong);
          logBc("send", "bc-debug:pong", channel, pong);
        }
      };
    } catch {
      /* noop */
    }
    return () => {
      if (bc) {
        bc.onmessage = null;
        bc.close();
      }
    };
  }, [channel]);
}
