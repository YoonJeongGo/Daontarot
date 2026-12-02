ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_due_at timestamptz;

UPDATE public.bookings
SET payment_due_at = created_at + interval '24 hours'
WHERE payment_due_at IS NULL;

ALTER TABLE public.bookings
  ALTER COLUMN payment_due_at SET DEFAULT (now() + interval '24 hours');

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

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_booking_created() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_overdue_unpaid_bookings(_grace_hours integer DEFAULT 0)
RETURNS TABLE(
  id uuid,
  booking_date date,
  booking_time time,
  party_size integer,
  price integer,
  status text,
  payment_due_at timestamptz,
  created_at timestamptz,
  depositor_name text,
  tarotist_name text,
  overdue_hours numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.id,
         b.booking_date,
         b.booking_time,
         b.party_size,
         b.price,
         b.status::text,
         COALESCE(b.payment_due_at, b.created_at + interval '24 hours') AS payment_due_at,
         b.created_at,
         b.depositor_name,
         t.name AS tarotist_name,
         round(extract(epoch FROM (now() - (COALESCE(b.payment_due_at, b.created_at + interval '24 hours') + make_interval(hours => GREATEST(COALESCE(_grace_hours, 0), 0))))) / 3600.0, 1) AS overdue_hours
  FROM public.bookings b
  LEFT JOIN public.tarotists t ON t.id = b.tarotist_id
  WHERE b.payment_status = 'unpaid'::payment_status
    AND b.status <> 'cancelled'::booking_status
    AND now() > COALESCE(b.payment_due_at, b.created_at + interval '24 hours')
                 + make_interval(hours => GREATEST(COALESCE(_grace_hours, 0), 0))
    AND (private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'ops_viewer'::app_role))
  ORDER BY payment_due_at ASC
  LIMIT 200;
$$;

REVOKE EXECUTE ON FUNCTION public.list_overdue_unpaid_bookings(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_overdue_unpaid_bookings(integer) TO authenticated;