-- 예약 변경 요청 추적 컬럼 추가
ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS pending_reschedule_date date,
  ADD COLUMN IF NOT EXISTS pending_reschedule_time time without time zone,
  ADD COLUMN IF NOT EXISTS reschedule_requested_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS reschedule_status text;

-- reschedule_status는 NULL(요청 없음) | 'pending' | 'approved' | 'rejected' 중 하나
-- CHECK 제약은 유연성을 위해 트리거 대신 간단히 enforce
ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_reschedule_status_check;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_reschedule_status_check
  CHECK (reschedule_status IS NULL OR reschedule_status IN ('pending', 'approved', 'rejected'));

CREATE INDEX IF NOT EXISTS idx_bookings_reschedule_status
  ON public.bookings (reschedule_status)
  WHERE reschedule_status = 'pending';