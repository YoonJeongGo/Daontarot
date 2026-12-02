CREATE OR REPLACE FUNCTION public.notify_booking_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_created', now());

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  VALUES (
    NEW.user_id,
    '예약이 접수됐어요',
    to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI') ||
      ' · ' || NEW.party_size || '명 · ' || NEW.price || '원',
    'booking',
    NEW.id
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_booking_created ON public.bookings;
CREATE TRIGGER trg_notify_booking_created
AFTER INSERT ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.notify_booking_created();