CREATE OR REPLACE FUNCTION public.notify_booking_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _due timestamptz;
  _pay record;
  _body text;
  _tname text;
  _admin_body text;
BEGIN
  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_created', now());

  _due := COALESCE(NEW.payment_due_at, NEW.created_at + interval '24 hours');

  SELECT bank_name, account_number, account_holder
    INTO _pay
  FROM public.payment_settings
  WHERE is_active = true
  ORDER BY updated_at DESC
  LIMIT 1;

  SELECT name INTO _tname FROM public.tarotists WHERE id = NEW.tarotist_id;

  _body := to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
    || ' · ' || NEW.party_size || '명 · ' || NEW.price || '원';

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  VALUES (NEW.user_id, '예약이 접수됐어요', _body, 'booking', NEW.id);

  IF NEW.payment_status IS DISTINCT FROM 'paid'::payment_status THEN
    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (
      NEW.user_id,
      '입금 안내',
      NEW.price || '원을 '
        || to_char(_due AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
        || '까지 입금해 주세요.'
        || CASE WHEN _pay.account_number IS NOT NULL
             THEN ' 입금 계좌: ' || _pay.bank_name || ' ' || _pay.account_number
                  || ' (예금주 ' || _pay.account_holder || ')'
             ELSE '' END
        || ' 기한이 지나면 예약이 자동으로 확정되지 않을 수 있어요.',
      'payment',
      NEW.id
    );
  END IF;

  _admin_body := COALESCE(_tname || ' · ', '') || _body
    || CASE WHEN NEW.payment_status IS DISTINCT FROM 'paid'::payment_status
         THEN ' · 입금 기한 ' || to_char(_due AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI')
         ELSE '' END;

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  SELECT ur.user_id, '새 예약이 접수됐어요', _admin_body, 'ops_booking', NEW.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::app_role, 'ops_viewer'::app_role)
    AND ur.user_id IS DISTINCT FROM NEW.user_id;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_booking_created() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_booking_pending_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _due timestamptz;
  _tname text;
  _body text;
BEGIN
  IF NEW.payment_status <> 'unpaid'::payment_status
     OR OLD.payment_status IS NOT DISTINCT FROM NEW.payment_status THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_pending_payment', now());

  _due := COALESCE(NEW.payment_due_at, NEW.created_at + interval '24 hours');
  SELECT name INTO _tname FROM public.tarotists WHERE id = NEW.tarotist_id;

  _body := COALESCE(_tname || ' · ', '')
    || to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
    || ' · ' || NEW.party_size || '명 · ' || NEW.price || '원 · 입금 기한 '
    || to_char(_due AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI');

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  SELECT ur.user_id, '입금 대기 예약이 있어요', _body, 'ops_booking', NEW.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::app_role, 'ops_viewer'::app_role);

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_booking_pending_payment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_booking_pending_payment ON public.bookings;
CREATE TRIGGER trg_notify_booking_pending_payment
AFTER UPDATE OF payment_status ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.notify_booking_pending_payment();