-- 결재(예약 변경) 요청 멱등성 보장 트리거.
-- 동일 booking 에 대해 이미 같은 (pending_reschedule_date, pending_reschedule_time)
-- 의 'pending' 변경 요청이 존재하면, 동일 페이로드의 후속 UPDATE 는 no-op 으로
-- 변환된다. 이로써 빠른 연타·재시도·동시성 상황에서도 중복 결재 요청
-- 레코드가 생성되거나 reschedule_requested_at 이 덮어써지지 않는다.

CREATE OR REPLACE FUNCTION private.bookings_dedupe_pending_reschedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.reschedule_status IS NOT DISTINCT FROM 'pending'
     AND OLD.reschedule_status IS NOT DISTINCT FROM 'pending'
     AND NEW.pending_reschedule_date IS NOT DISTINCT FROM OLD.pending_reschedule_date
     AND NEW.pending_reschedule_time IS NOT DISTINCT FROM OLD.pending_reschedule_time
  THEN
    -- 동일 요청이 이미 등록된 상태 → UPDATE 자체를 취소(no-op).
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS bookings_dedupe_pending_reschedule ON public.bookings;
CREATE TRIGGER bookings_dedupe_pending_reschedule
BEFORE UPDATE ON public.bookings
FOR EACH ROW
EXECUTE FUNCTION private.bookings_dedupe_pending_reschedule();

-- 부분 유니크 인덱스: 한 booking 당 'pending' 결재 요청은 동시에 1건만 존재 가능.
-- (재예약 요청을 새 row 로 만들지 않더라도, 이후 별도 테이블로 이력화할 때를
-- 대비한 안전망. 현재 스키마에서는 booking 당 row 가 1개이므로 자명하지만
-- 명시적으로 의도를 표현해 둔다.)
CREATE UNIQUE INDEX IF NOT EXISTS bookings_one_pending_reschedule_per_booking
ON public.bookings (id)
WHERE reschedule_status = 'pending';