CREATE OR REPLACE FUNCTION public.notify_booking_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  label text;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  -- Auto-cancel already inserts its own 'booking_cancelled' notification;
  -- skip the generic status-change notice to avoid duplicates.
  IF NEW.status::text = 'cancelled'
     AND NEW.auto_cancelled_at IS NOT NULL
     AND OLD.auto_cancelled_at IS NULL THEN
    RETURN NEW;
  END IF;

  label := CASE NEW.status::text
    WHEN 'pending_payment' THEN '입금 대기'
    WHEN 'confirmed' THEN '예약 확정'
    WHEN 'completed' THEN '상담 완료'
    WHEN 'cancelled' THEN '예약 취소'
    ELSE NEW.status::text
  END;

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  VALUES (
    NEW.user_id,
    format('예약 상태가 ''%s''로 변경됐어요', label),
    format('%s %s 예약(%s원)이 %s 상태로 변경됐습니다.%s',
           NEW.booking_date, to_char(NEW.booking_time, 'HH24:MI'),
           to_char(NEW.price, 'FM999,999,999'), label,
           CASE WHEN NEW.status::text = 'cancelled' AND NEW.cancel_reason IS NOT NULL
                THEN ' 사유: ' || NEW.cancel_reason ELSE '' END),
    'booking_status',
    NEW.id
  );

  RETURN NEW;
END;
$$;