ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS contact_phone text;

UPDATE public.bookings b
SET contact_phone = p.phone
FROM public.profiles p
WHERE p.user_id = b.user_id
  AND b.contact_phone IS NULL
  AND p.phone IS NOT NULL;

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
  _contact text;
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

  _contact := COALESCE(NEW.contact_phone, (SELECT phone FROM public.profiles WHERE user_id = NEW.user_id));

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
    || CASE WHEN _contact IS NOT NULL THEN ' · 연락처 ' || _contact ELSE '' END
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

CREATE OR REPLACE FUNCTION public.notify_booking_paid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _tarotist text;
  _body text;
  _contact text;
BEGIN
  IF NEW.payment_status = 'paid' AND (OLD.payment_status IS DISTINCT FROM 'paid') THEN
    SELECT name INTO _tarotist FROM public.tarotists WHERE id = NEW.tarotist_id;
    _contact := COALESCE(NEW.contact_phone, (SELECT phone FROM public.profiles WHERE user_id = NEW.user_id));

    _body := to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
      || ' · ' || COALESCE(_tarotist, '상담사') || ' · ' || NEW.party_size || '명 · '
      || NEW.duration_min || '분 · ' || NEW.price || '원';

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_paid', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT ur.user_id, '결제 완료 상담 일정',
      _body || CASE WHEN _contact IS NOT NULL THEN ' · 연락처 ' || _contact ELSE '' END,
      'booking', NEW.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (NEW.user_id, '결제가 완료됐어요', _body, 'booking', NEW.id);
  END IF;
  RETURN NEW;
END;
$$;