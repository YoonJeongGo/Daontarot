import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  applyDateAvailability,
  isPastBookingSlot,
  kstParts,
  type WeeklyAvailability,
} from "@/lib/booking-slots";
import type { ReserveSearch } from "@/lib/consult-navigation";
import { readBookingOffer } from "@/lib/counselor-booking-option";
import { toast } from "@/lib/toast-dedupe";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useDateScheduleRules } from "@/lib/use-date-schedule-rules";

type Tarotist = {
  id: string;
  name: string;
  title: string;
  price_30min: number;
  booking_offer?: unknown;
  chat_trial_price?: number | null;
};

function normTime(t: string) {
  const hhmm = t.slice(0, 5);
  return hhmm.indexOf(":") === 1 ? `0${hhmm}` : hhmm;
}

export function useReservationSchedule(selection: ReserveSearch, availabilityRevision: number) {
  const [tarotists, setTarotists] = useState<Tarotist[]>([]);
  const [tarotistId, setTarotistId] = useState<string | null>(null);
  const [date, setDate] = useState(() =>
    selection.date && selection.date >= kstParts().dateKey ? selection.date : kstParts().dateKey,
  );
  const [chosenTime, setTime] = useState<string | null>(
    selection.date === date ? (selection.time ?? null) : null,
  );
  const [offerRevision, setOfferRevision] = useState(0);
  const [listStatus, setListStatus] = useState<"loading" | "error" | "ready">("loading");
  const weekly = useCommunityLoad<WeeklyAvailability[]>(
    `reserve-weekly:${tarotistId ?? ""}`,
    !!tarotistId,
    async () => {
      if (!tarotistId) throw new Error("No selected counselor");
      const { data, error } = await supabase
        .from("tarotist_availability")
        .select("day_of_week, start_time, end_time, slot_duration_min")
        .eq("tarotist_id", tarotistId)
        .eq("is_active", true);
      if (error || !Array.isArray(data)) throw new Error("Weekly availability unavailable");
      return data;
    },
    false,
  );
  const dateSchedule = useDateScheduleRules(tarotistId, date);
  const [booked, setBooked] = useState<string[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotError, setSlotError] = useState(false);
  const [slotRetry, setSlotRetry] = useState(0);
  const selectedTarotist = tarotists.find((t) => t.id === tarotistId) ?? null;
  const offer = readBookingOffer(selectedTarotist?.booking_offer);
  useEffect(() => {
    let current = true;
    setListStatus("loading");
    void (async () => {
      const { data, error } = await supabase
        .from("tarotists")
        .select("id, name, title, price_30min, booking_offer, chat_trial_price")
        .eq("is_active", true)
        .order("name", { ascending: true })
        .order("id", { ascending: true });
      if (!current) return;
      if (error) {
        setTarotists([]);
        setListStatus("error");
        toast.error("타로 선생님 정보를 불러오지 못했어요");
        return;
      }
      const rows = (data ?? []) as unknown as Tarotist[];
      setListStatus("ready");
      setTarotists(rows);
      setTarotistId((previous) => {
        const chosen = previous ?? selection.tarotistId;
        if (!chosen) return rows[0]?.id ?? null;
        return rows.some((row) => row.id === chosen) ? chosen : null;
      });
    })();
    return () => {
      current = false;
    };
  }, [offerRevision, selection.tarotistId]);

  useEffect(() => {
    if (!tarotistId || !date) return;
    let alive = true;
    setLoadingSlots(true);
    setSlotError(false);
    void (async () => {
      const params = {
        _tarotist_id: tarotistId,
        _booking_date: date,
        // Avoid ambiguity with the legacy two-argument PostgREST overload.
        _time_from: null,
        _time_to: null,
      };
      const { data, error } = await supabase.rpc("get_booked_slots", params);
      if (!alive) return;
      setSlotError(!!error);
      setBooked(((data ?? []) as { booking_time: string }[]).map((r) => normTime(r.booking_time)));
      setLoadingSlots(false);
    })().catch(() => {
      if (alive) {
        setSlotError(true);
        setLoadingSlots(false);
      }
    });
    return () => {
      alive = false;
    };
  }, [tarotistId, date, slotRetry, availabilityRevision]);

  const slots = useMemo(() => {
    if (!date || !weekly.data || dateSchedule.loading || dateSchedule.error) return [];
    const dow = new Date(`${date}T00:00:00`).getDay();
    return applyDateAvailability(
      weekly.data,
      dateSchedule.rules.filter((rule) => rule.schedule_date === date),
      dow,
    );
  }, [weekly.data, date, dateSchedule.loading, dateSchedule.error, dateSchedule.rules]);

  function isTimeAvailable(slot: string) {
    return (
      !loadingSlots &&
      !slotError &&
      slots.includes(slot) &&
      !booked.includes(slot) &&
      !isPastBookingSlot(date, slot)
    );
  }

  function selectCounselor(id: string) {
    if (id !== tarotistId) setTime(null);
    setTarotistId(id);
  }

  function selectDate(value: string) {
    setDate(value);
    setTime(null);
  }

  function refreshOffers() {
    setTarotists([]);
    setOfferRevision((revision) => revision + 1);
  }

  return {
    tarotists,
    tarotistId,
    selectedTarotist,
    offer,
    listStatus,
    date,
    time: chosenTime && isTimeAvailable(chosenTime) ? chosenTime : null,
    slots,
    weekly,
    dateSchedule,
    slotError,
    loadingSlots,
    isTimeAvailable,
    selectCounselor,
    selectDate,
    selectTime: setTime,
    clearTime: () => setTime(null),
    refreshOffers,
    retrySlots: () => setSlotRetry((revision) => revision + 1),
  };
}

export type ReservationSchedule = ReturnType<typeof useReservationSchedule>;
