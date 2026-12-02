ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS auto_cancelled_at timestamptz;

CREATE OR REPLACE FUNCTION public.cancel_overdue_unpaid_bookings(_grace_hours integer DEFAULT 24)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  t_name text;
  cancelled_count integer := 0;
  grace interval := make_interval(hours => GREATEST(COALESCE(_grace_hours, 0), 0));
BEGIN
  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND COALESCE(b.payment_due_at, b.created_at + interval '24 hours') + grace < now()
    FOR UPDATE
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    UPDATE public.bookings
    SET status = 'cancelled',
        cancelled_at = now(),
        auto_cancelled_at = now(),
        refund_policy_applied = COALESCE(refund_policy_applied, 'auto_cancel_unpaid')
    WHERE id = r.id;

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_auto_cancelled', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT ur.user_id,
           '미결제 예약 자동 취소',
           format('%s %s · %s · %s명 · %s원 — 입금 기한 경과로 자동 취소되었습니다.',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999')),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '예약이 자동 취소되었습니다',
            format('%s %s 예약(%s원)이 입금 기한 경과로 자동 취소되었습니다. 다시 예약하시려면 예약 화면에서 새로 신청해 주세요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999')),
            'booking_cancelled',
            r.id);

    cancelled_count := cancelled_count + 1;
  END LOOP;
  RETURN cancelled_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_overdue_unpaid_bookings(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_overdue_unpaid_bookings(integer) TO service_role;

SELECT cron.schedule('cancel-overdue-unpaid-bookings', '10 * * * *', $$SELECT public.cancel_overdue_unpaid_bookings(24);$$);