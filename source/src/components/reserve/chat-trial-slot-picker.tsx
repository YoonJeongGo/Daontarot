import { useEffect, useRef } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { bookingClient } from "@/lib/booking-contracts";
import { kstParts } from "@/lib/booking-slots";
import { useCommunityLoad } from "@/lib/use-community-load";

const slotsSchema = z.array(
  z.object({
    time: z.string().regex(/^\d{2}:\d{2}(?::\d{2})?$/),
    available: z.boolean(),
  }),
);

type Props = {
  counselorId: string;
  date: string;
  time: string;
  onDateChange: (date: string) => void;
  onTimeChange: (time: string) => void;
  revision?: number;
  initialTime?: string;
};

export function ChatTrialSlotPicker({
  counselorId,
  date,
  time,
  onDateChange,
  onTimeChange,
  revision = 0,
  initialTime,
}: Props) {
  const initial = useRef({ counselorId, date, time: initialTime });
  const slots = useCommunityLoad(
    `trial-slots:${counselorId}:${date}:${revision}`,
    Boolean(date),
    async () => {
      const { data, error } = await bookingClient(supabase).rpc("get_available_booking_slots", {
        _tarotist_id: counselorId,
        _booking_date: date,
        _duration_min: 15,
      });
      if (error) throw new Error("시간 조회 실패");
      return slotsSchema
        .parse(data)
        .filter((slot) => slot.available)
        .map((slot) => slot.time.slice(0, 5));
    },
    false,
  );
  useEffect(() => {
    const prefill = initial.current;
    if (prefill.time && slots.data) {
      const requested = prefill.time;
      prefill.time = undefined;
      if (
        prefill.counselorId === counselorId &&
        prefill.date === date &&
        slots.data.includes(requested)
      )
        onTimeChange(requested);
    }
  }, [counselorId, date, slots.data, onTimeChange]);
  useEffect(() => {
    if (time && (slots.error || (slots.data && !slots.data.includes(time)))) onTimeChange("");
  }, [time, slots.data, slots.error, onTimeChange]);
  return (
    <div className="space-y-3">
      <label className="block">
        체험 예약일
        <Input
          type="date"
          min={kstParts().dateKey}
          value={date}
          className="mt-1 max-w-xs"
          onChange={(e) => onDateChange(e.target.value)}
        />
      </label>
      {slots.loading && <p role="status">체험 예약 시간을 확인하고 있어요.</p>}
      {slots.error && (
        <p role="alert">
          체험 예약 시간을 불러오지 못했습니다.{" "}
          <Button type="button" variant="link" onClick={slots.reload}>
            시간 다시 확인
          </Button>
        </p>
      )}
      {slots.data &&
        (slots.data.length ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="체험 예약 시간">
            {slots.data.map((slot) => (
              <Button
                type="button"
                key={slot}
                size="sm"
                aria-pressed={slot === time}
                variant={slot === time ? "default" : "outline"}
                onClick={() => onTimeChange(slot)}
              >
                {slot}
              </Button>
            ))}
          </div>
        ) : (
          <p>이 날짜에 가능한 체험 예약 시간이 없습니다.</p>
        ))}
    </div>
  );
}
