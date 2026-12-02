import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient, dataRows } from "./booking-contracts";
import { kstParts, normalizeTime, type DateAvailabilityRule } from "./booking-slots";

export type DatedScheduleRule = DateAvailabilityRule & { schedule_date: string };
export function weekDateRange(weekOffset: number) {
  const start = new Date(`${kstParts().dateKey}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() + weekOffset * 7);
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}
export async function loadDateScheduleRules(
  client: unknown,
  tarotistId: string,
  from: string,
  to: string,
  selectedDate?: string | null,
) {
  const db = bookingClient(client);
  const results = await Promise.all([
    db.rpc("get_tarotist_date_availability_range", {
      _tarotist_id: tarotistId,
      _from: from,
      _to: to,
    }),
    ...(selectedDate && (selectedDate < from || selectedDate > to)
      ? [
          db.rpc("get_tarotist_date_availability_range", {
            _tarotist_id: tarotistId,
            _from: selectedDate,
            _to: selectedDate,
          }),
        ]
      : []),
  ]);
  return results.flatMap((result) => {
    if (result.error || !Array.isArray(result.data))
      throw new Error("날짜별 일정을 확인하지 못했습니다. 다시 시도해주세요.");
    if (dataRows(result.data).length !== result.data.length)
      throw new Error("날짜별 일정 응답이 올바르지 않습니다");
    return dataRows(result.data).map((row): DatedScheduleRule => {
      if (
        typeof row.schedule_date !== "string" ||
        !["closed", "override", "blocked"].includes(String(row.kind)) ||
        !Number.isInteger(row.slot_duration_min) ||
        (row.kind !== "closed" &&
          (!normalizeTime(String(row.start_time)) || !normalizeTime(String(row.end_time))))
      )
        throw new Error("날짜별 일정 응답이 올바르지 않습니다");
      return row as DatedScheduleRule;
    });
  });
}
/** Errors fail closed. A missing RPC is never interpreted as no exceptions. */
export function useDateScheduleRules(
  tarotistId: string | null | undefined,
  selectedDate?: string | null,
  windowOrWeek: number | { from: string; to: string } = 0,
) {
  const { from, to } =
    typeof windowOrWeek === "number" ? weekDateRange(windowOrWeek) : windowOrWeek;
  // The visible range already covers an in-range selection. Clearing an invalid
  // selection must not discard these rules and briefly reopen a closed day.
  // An existing selection outside the displayed range needs its own lookup.
  const extraDate =
    selectedDate && (selectedDate < from || selectedDate > to) ? selectedDate : null;
  const key = `${tarotistId ?? ""}|${from}|${to}|${extraDate ?? ""}`;
  const [state, setState] = useState<{
    key: string;
    rules: DatedScheduleRule[];
    loading: boolean;
    error: string;
  }>({ key: "", rules: [], loading: true, error: "" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent<{ tarotistId: string }>).detail?.tarotistId === tarotistId)
        setRetry((value) => value + 1);
    };
    window.addEventListener("daon:schedule-changed", refresh);
    return () => window.removeEventListener("daon:schedule-changed", refresh);
  }, [tarotistId]);
  useEffect(() => {
    let alive = true;
    if (!tarotistId) {
      setState({ key, rules: [], loading: false, error: "" });
      return;
    }
    setState({ key, rules: [], loading: true, error: "" });
    void loadDateScheduleRules(supabase, tarotistId, from, to, extraDate).then(
      (rules) => {
        if (alive) setState({ key, rules, loading: false, error: "" });
      },
      (cause) => {
        if (alive)
          setState({
            key,
            rules: [],
            loading: false,
            error: cause instanceof Error ? cause.message : "날짜별 일정 확인 실패",
          });
      },
    );
    return () => {
      alive = false;
    };
  }, [tarotistId, from, to, extraDate, key, retry]);
  const current = state.key === key ? state : { rules: [], loading: !!tarotistId, error: "" };
  return { ...current, retry: () => setRetry((value) => value + 1) };
}
