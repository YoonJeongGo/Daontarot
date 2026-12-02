import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import {
  endTarotistPresenceFn,
  getMyCommunityContextFn,
  heartbeatTarotistFn,
} from "@/lib/community.functions";
import { registerPresenceStop } from "@/lib/presence-lifecycle";
import { Button } from "@/components/ui/button";

const preferenceEvent = "daon:presence-preference";
const statusEvent = "daon:presence-status";
function preferenceKey(userId: string) {
  return `daon:presence-away:${userId}`;
}
function isAway(userId: string) {
  try {
    return sessionStorage.getItem(preferenceKey(userId)) === "true";
  } catch {
    return false;
  }
}
type Status = { tarotistId: string; state: "online" | "away" | "unknown" | "offline" };
function publishStatus(status: Status) {
  window.dispatchEvent(new CustomEvent(statusEvent, { detail: status }));
}

/** Mount once under AuthProvider. Ordinary customers never create heartbeats. */
export function TarotistPresenceTracker() {
  const { user, loading } = useAuth();
  const userId = user?.id;
  const load = useServerFn(getMyCommunityContextFn);
  const heartbeat = useServerFn(heartbeatTarotistFn);
  const end = useServerFn(endTarotistPresenceFn);
  const calls = useRef({ load, heartbeat, end });
  calls.current = { load, heartbeat, end };
  useEffect(() => {
    if (!userId || loading) return;
    let active = true;
    let busy = false;
    let pending = false;
    let context: { tarotistId: string } | null = null;
    let notCounselor = false;
    let sessionId: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = async () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (context) publishStatus({ tarotistId: context.tarotistId, state: "offline" });
      if (sessionId) await calls.current.end({ data: { sessionId } });
    };
    const unregister = registerPresenceStop(stop);
    const pulse = async () => {
      if (!active || notCounselor) return;
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      if (timer) clearTimeout(timer);
      let nextSeconds = 60;
      try {
        if (!context) {
          const loaded = await calls.current.load();
          if (!active) return;
          if (!loaded) {
            notCounselor = true;
            return;
          }
          if (typeof loaded.tarotistId !== "string" || !loaded.tarotistId) {
            throw new Error("Invalid counselor presence context");
          }
          context = loaded;
          sessionId = crypto.randomUUID();
        }
        const state = document.visibilityState === "hidden" || isAway(userId) ? "away" : "online";
        const result = await calls.current.heartbeat({
          data: { sessionId: sessionId!, tarotistId: context.tarotistId, state },
        });
        if (!active) return;
        if (
          !result ||
          !Number.isFinite(result.heartbeatSeconds) ||
          (result.state !== "online" && result.state !== "away")
        ) {
          throw new Error("Invalid counselor heartbeat response");
        }
        nextSeconds = Math.max(30, Math.min(300, result.heartbeatSeconds));
        publishStatus({ tarotistId: context.tarotistId, state: result.state });
      } catch {
        if (active && context) publishStatus({ tarotistId: context.tarotistId, state: "unknown" });
      } finally {
        busy = false;
        if (active && !notCounselor) {
          if (pending) {
            pending = false;
            void pulse();
          } else timer = setTimeout(() => void pulse(), nextSeconds * 1000);
        }
      }
    };
    const refresh = () => {
      void pulse();
    };
    const pageHide = () => {
      void stop().catch(() => undefined);
    };
    // A bfcache restoration retains this mounted component. Start a fresh ID;
    // the ended ID must never be reused, even if an old heartbeat finishes late.
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted && !active) {
        active = true;
        context = null;
        sessionId = null;
        notCounselor = false;
        void pulse();
      }
    };
    window.addEventListener(preferenceEvent, refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    void pulse();
    return () => {
      unregister();
      window.removeEventListener(preferenceEvent, refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
      void stop().catch(() => undefined);
    };
  }, [userId, loading]);
  return null;
}

export function TarotistPresence({ tarotistId }: { tarotistId: string }) {
  const { user } = useAuth();
  return user ? (
    <PresenceControls key={`${user.id}:${tarotistId}`} tarotistId={tarotistId} userId={user.id} />
  ) : null;
}
function PresenceControls({ tarotistId, userId }: { tarotistId: string; userId: string }) {
  const [away, setAway] = useState(() => typeof window !== "undefined" && isAway(userId));
  const [state, setState] = useState<Status["state"]>("unknown");
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<Status>).detail;
      if (detail?.tarotistId === tarotistId) setState(detail.state);
    };
    window.addEventListener(statusEvent, listener);
    window.dispatchEvent(new Event(preferenceEvent));
    return () => window.removeEventListener(statusEvent, listener);
  }, [tarotistId]);
  const change = (next: boolean) => {
    setAway(next);
    try {
      sessionStorage.setItem(preferenceKey(userId), String(next));
    } catch {
      setState("unknown");
    }
    window.dispatchEvent(new Event(preferenceEvent));
  };
  return (
    <section className="rounded-xl border border-border p-4 space-y-3" aria-label="내 접속 상태">
      <h2 className="font-semibold">내 접속 상태</h2>
      <p role="status">
        {state === "online"
          ? "접속 중"
          : state === "away"
            ? "자리 비움"
            : state === "offline"
              ? "오프라인"
              : "접속 상태를 확인하지 못했습니다"}
      </p>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={away} onChange={(event) => change(event.target.checked)} />
        이 탭을 자리 비움으로 표시
      </label>
      <p className="text-xs text-muted-foreground">
        접속 상태는 예약 가능 시간과 별개입니다. 다른 활성 탭이 있으면 접속 중으로 표시될 수 있으며,
        연결이 끊기면 마지막 확인 후 약 3분 안에 해제됩니다.
      </p>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => window.dispatchEvent(new Event(preferenceEvent))}
      >
        접속 상태 다시 확인
      </Button>
    </section>
  );
}
