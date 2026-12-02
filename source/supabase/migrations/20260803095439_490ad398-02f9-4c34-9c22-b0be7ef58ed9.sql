-- 취소되지 않은 예약의 (상담사, 날짜, 시간) 중복을 DB 레벨에서 차단
CREATE UNIQUE INDEX IF NOT EXISTS bookings_unique_active_slot
  ON public.bookings (tarotist_id, booking_date, booking_time)
  WHERE status <> 'cancelled'::booking_status;

CREATE OR REPLACE FUNCTION public.enforce_booking_slot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_is_admin boolean;
  v_conflict boolean;
BEGIN
  IF NEW.status = 'cancelled'::booking_status THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.tarotist_id = OLD.tarotist_id
     AND NEW.booking_date = OLD.booking_date
     AND NEW.booking_time = OLD.booking_time
     AND OLD.status <> 'cancelled'::booking_status THEN
    RETURN NEW;
  END IF;

  v_is_admin := private.has_role(auth.uid(), 'admin'::app_role);

  -- 과거 시간대 예약 금지 (KST 기준). 관리자는 보정 목적의 조정 허용.
  IF NOT v_is_admin THEN
    IF (NEW.booking_date + NEW.booking_time)
       <= ((now() AT TIME ZONE 'Asia/Seoul')::timestamp) THEN
      RAISE EXCEPTION 'Cannot book a slot in the past';
    END IF;
  END IF;

  -- 이미 점유된 슬롯 금지
  SELECT EXISTS (
    SELECT 1 FROM public.bookings b
    WHERE b.tarotist_id = NEW.tarotist_id
      AND b.booking_date = NEW.booking_date
      AND b.booking_time = NEW.booking_time
      AND b.status <> 'cancelled'::booking_status
      AND b.id <> NEW.id
  ) INTO v_conflict;

  IF v_conflict THEN
    RAISE EXCEPTION 'Selected time slot is no longer available';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_booking_slot() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_booking_slot_trg ON public.bookings;
CREATE TRIGGER enforce_booking_slot_trg
BEFORE INSERT OR UPDATE OF tarotist_id, booking_date, booking_time, status
ON public.bookings
FOR EACH ROW
EXECUTE FUNCTION public.enforce_booking_slot();