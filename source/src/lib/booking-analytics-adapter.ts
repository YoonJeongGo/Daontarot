import { supabase } from "@/integrations/supabase/client";
import { onBookingCancelEvent, type BookingCancelEvent } from "@/lib/booking-analytics";

const ENDPOINT = "/api/public/analytics/booking-cancel";
const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 500;
const RETRY_QUEUE_KEY = "booking-analytics:retry-queue";
const MAX_QUEUE = 50;

type GtagFn = (command: "event", eventName: string, params?: Record<string, unknown>) => void;
type SegmentAnalytics = {
  track: (event: string, props?: Record<string, unknown>) => void;
};
declare global {
  interface Window {
    gtag?: GtagFn;
    analytics?: SegmentAnalytics;
  }
}

function toPayload(event: BookingCancelEvent, userId: string | null) {
  const base = {
    type: event.type,
    bookingId: event.bookingId,
    wasPaid: event.wasPaid,
    durationMs: event.durationMs,
    source: event.source,
    at: event.at,
    userId,
    idempotencyKey: event.idempotencyKey,
  };
  if (event.type === "booking_cancel_success") {
    return {
      ...base,
      refundPolicy: event.refundPolicy,
      refundAmount: event.refundAmount,
      message: null,
    };
  }
  return {
    ...base,
    refundPolicy: null,
    refundAmount: null,
    message: event.message,
  };
}

type QueuedPayload = ReturnType<typeof toPayload>;

function readQueue(): QueuedPayload[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(RETRY_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedPayload[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedPayload[]) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(RETRY_QUEUE_KEY, JSON.stringify(queue.slice(-MAX_QUEUE)));
  } catch {
    // storage full / disabled — ignore
  }
}

function enqueue(payload: QueuedPayload) {
  const queue = readQueue();
  queue.push(payload);
  writeQueue(queue);
}

// sendBeacon 은 Authorization 헤더를 설정할 수 없어 사용하지 않습니다.
// 서버가 인증된 사용자만 이벤트를 기록하도록 강제하기 때문입니다.
function tryBeacon(_body: string): boolean {
  return false;
}

async function getAccessToken(): Promise<string | null> {
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function tryFetch(body: string): Promise<boolean> {
  try {
    const token = await getAccessToken();
    if (!token) return false;
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body,
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function sendWithRetry(
  payload: QueuedPayload,
  { useBeacon = true }: { useBeacon?: boolean } = {},
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const body = JSON.stringify(payload);

  // Prefer beacon first (survives page unload). Treat success as best-effort delivery.
  if (useBeacon && tryBeacon(body)) return true;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const ok = await tryFetch(body);
    if (ok) return true;
    if (attempt < MAX_ATTEMPTS) {
      const delay = BASE_DELAY_MS * 2 ** (attempt - 1);
      await sleep(delay + Math.random() * 100);
    }
  }

  // Final fallback: beacon once more in case fetch is blocked but beacon isn't.
  if (!useBeacon && tryBeacon(body)) return true;

  if (import.meta.env.DEV) {
    console.warn("[analytics] booking-cancel delivery failed; queued for retry");
  }
  return false;
}

function sendToServer(payload: QueuedPayload) {
  if (typeof window === "undefined") return;
  void sendWithRetry(payload).then((ok) => {
    if (!ok) enqueue(payload);
  });
}

async function flushQueue() {
  if (typeof window === "undefined") return;
  const queue = readQueue();
  if (queue.length === 0) return;
  const remaining: QueuedPayload[] = [];
  for (const payload of queue) {
    const ok = await sendWithRetry(payload, { useBeacon: false });
    if (!ok) remaining.push(payload);
  }
  writeQueue(remaining);
}

function flushQueueBeacon() {
  // Synchronous best-effort flush on unload.
  const queue = readQueue();
  if (queue.length === 0) return;
  const remaining: QueuedPayload[] = [];
  for (const payload of queue) {
    if (!tryBeacon(JSON.stringify(payload))) remaining.push(payload);
  }
  writeQueue(remaining);
}

function sendToGtag(event: BookingCancelEvent) {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return;
  try {
    window.gtag("event", event.type, {
      booking_id: event.bookingId,
      was_paid: event.wasPaid,
      duration_ms: event.durationMs,
      source: event.source,
      ...(event.type === "booking_cancel_success"
        ? {
            refund_policy: event.refundPolicy,
            value: event.refundAmount,
            currency: "KRW",
          }
        : { failure_message: event.message }),
    });
  } catch {
    // ignore
  }
}

function sendToSegment(event: BookingCancelEvent) {
  if (typeof window === "undefined" || !window.analytics?.track) return;
  try {
    window.analytics.track(event.type, {
      bookingId: event.bookingId,
      wasPaid: event.wasPaid,
      durationMs: event.durationMs,
      source: event.source,
      ...(event.type === "booking_cancel_success"
        ? {
            refundPolicy: event.refundPolicy,
            refundAmount: event.refundAmount,
          }
        : { failureMessage: event.message }),
    });
  } catch {
    // ignore
  }
}

let installed = false;
/**
 * Install the booking cancel analytics adapter once per app boot.
 * Forwards events to:
 *  - POST /api/public/analytics/booking-cancel (persisted in booking_cancel_events)
 *  - window.gtag (Google Analytics 4 / gtag.js) if loaded
 *  - window.analytics (Segment analytics.js) if loaded
 */
export function installBookingAnalyticsAdapter(): () => void {
  if (installed || typeof window === "undefined") return () => {};
  installed = true;
  const off = onBookingCancelEvent((event) => {
    void (async () => {
      let userId: string | null = null;
      try {
        const { data } = await supabase.auth.getSession();
        userId = data.session?.user?.id ?? null;
      } catch {
        // ignore — analytics works without user id
      }
      sendToServer(toPayload(event, userId));
      sendToGtag(event);
      sendToSegment(event);
    })();
  });

  // Flush any payloads queued from previous sessions / failed attempts.
  void flushQueue();
  const onOnline = () => {
    void flushQueue();
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") void flushQueue();
    else flushQueueBeacon();
  };
  const onPageHide = () => flushQueueBeacon();
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);

  return () => {
    installed = false;
    off();
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onPageHide);
  };
}
