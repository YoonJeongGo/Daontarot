CREATE OR REPLACE FUNCTION public.notify_booking_paid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _tarotist text;
  _body text;
BEGIN
  IF NEW.payment_status = 'paid' AND (OLD.payment_status IS DISTINCT FROM 'paid') THEN
    SELECT name INTO _tarotist FROM public.tarotists WHERE id = NEW.tarotist_id;

    _body := to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
      || ' · ' || COALESCE(_tarotist, '상담사') || ' · ' || NEW.party_size || '명 · '
      || NEW.duration_min || '분 · ' || NEW.price || '원';

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_paid', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT ur.user_id, '결제 완료 상담 일정', _body, 'booking', NEW.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (NEW.user_id, '결제가 완료됐어요', _body, 'booking', NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_booking_paid() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_booking_paid ON public.bookings;
CREATE TRIGGER trg_notify_booking_paid
AFTER UPDATE ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.notify_booking_paid();