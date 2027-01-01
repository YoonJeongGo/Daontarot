import { supabase } from "@/integrations/supabase/client";
import { normalizeTime } from "@/lib/booking-slots";

/**
 * 슬롯 조회 실패 시 오류 종류별 재시도 간격(ms).
 * 배열 길이는 재시도 횟수와 연동되며, 빈 배열이면 재시도하지 않는다.
 */
const SLOTS_RETRY_DELAYS_MS = {
  network: [400, 800, 1600],
  server: [1000, 2500],
  parse: [500],
  client: [] as number[],
} as const;

type ServerSlot = { time: string; available: boolean; past: boolean; booked: boolean };
export type SlotsError = {
  kind: "network" | "server" | "client" | "parse";
  status?: number;
  message: string;
};

export type SlotRetry = { attempt: number; max: number; nextRetryAt: number };

// 가용 시간 API를 한 번 시도. 성공 시 slots 반환, 실패 시 분류된 에러 반환.
const attemptFetchSlots = async (
  tarotistId: string,
  date: string,
  duration: number,
  signal: AbortSignal,
): Promise<{ ok: true; slots: ServerSlot[] } | { ok: false; error: SlotsError }> => {
  try {
    const res = await fetch(
      `/api/public/available-slots?tarotist_id=${encodeURIComponent(
        tarotistId,
      )}&date=${encodeURIComponent(date)}&duration=${duration}`,
      { signal },
    );
    if (res.ok) {
      const json = (await res.json()) as { slots?: ServerSlot[] };
      return { ok: true, slots: json.slots ?? [] };
    }
    let detail = "";
    try {
      const j = (await res.clone().json()) as { error?: string };
      detail = j?.error ?? "";
    } catch {
      try {
        detail = (await res.text()).slice(0, 140);
      } catch {
        /* ignore */
      }
    }
    return {
      ok: false,
      error: {
        kind: res.status >= 500 ? "server" : "client",
        status: res.status,
        message: detail || `요청이 실패했습니다 (HTTP ${res.status}).`,
      },
    };
  } catch (e) {
    return {
      ok: false,
      error: {
        kind: "network",
        message:
          e instanceof Error && e.message ? e.message : "네트워크 연결을 확인할 수 없습니다.",
      },
    };
  }
};

// Changing the selected date must cancel both pending retries and in-flight requests.
function waitForRetry(ms: number, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted || !navigator.onLine) return resolve(false);
    const timer = window.setTimeout(() => finish(true), ms);
    const stop = () => finish(false);
    function finish(retry: boolean) {
      window.clearTimeout(timer);
      window.removeEventListener("offline", stop);
      signal.removeEventListener("abort", stop);
      resolve(retry);
    }
    window.addEventListener("offline", stop);
    signal.addEventListener("abort", stop);
  });
}

export function loadWeeklyAvailability(tarotistId: string) {
  return supabase
    .from("tarotist_availability")
    .select("day_of_week, start_time, end_time, slot_duration_min")
    .eq("tarotist_id", tarotistId)
    .eq("is_active", true);
}

async function bookedTimesFallback(tarotistId: string, date: string) {
  const { data, error } = await supabase.rpc("get_booked_slots", {
    _tarotist_id: tarotistId,
    _booking_date: date,
    // The fallback must also resolve to one PostgREST overload.
    _time_from: null,
    _time_to: null,
  });
  if (error) return [];
  return ((data ?? []) as Array<{ booking_time: string }>).map((row) =>
    normalizeTime(row.booking_time),
  );
}

export async function loadRescheduleSlots(
  tarotistId: string,
  date: string,
  duration: number,
  signal: AbortSignal,
  onRetry: (info: SlotRetry) => void,
) {
  if (!navigator.onLine) return null;
  let delays: readonly number[] | undefined;
  let max = 1;
  for (let attempt = 1; !signal.aborted; attempt++) {
    const result = await attemptFetchSlots(tarotistId, date, duration, signal);
    if (signal.aborted) return null;
    if (result.ok) {
      return {
        bookedTimes: result.slots.filter((slot) => slot.booked).map((slot) => slot.time),
        slotsError: null,
      };
    }
    // Keep the first error's delay sequence. A later error may extend the retry limit.
    const policy = SLOTS_RETRY_DELAYS_MS[result.error.kind];
    delays ??= policy;
    max = Math.max(max, policy.length + 1);
    if (attempt >= max) {
      return { bookedTimes: await bookedTimesFallback(tarotistId, date), slotsError: result.error };
    }
    const delay = delays[attempt - 1] ?? delays[delays.length - 1] ?? 500;
    onRetry({ attempt: attempt + 1, max, nextRetryAt: Date.now() + delay });
    if (!(await waitForRetry(delay, signal))) return null;
  }
  return null;
}
