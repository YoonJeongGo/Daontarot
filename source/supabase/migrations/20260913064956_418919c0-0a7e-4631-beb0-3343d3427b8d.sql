ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS overdue_notified_at timestamp with time zone;

CREATE OR REPLACE FUNCTION public.notify_overdue_unpaid_bookings()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  t_name text;
  notified_count integer := 0;
BEGIN
  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND b.payment_due_at IS NOT NULL
      AND b.payment_due_at < now()
      AND b.overdue_notified_at IS NULL
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    -- 운영 대시보드 이벤트
    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_overdue', now());

    -- 관리자·운영자 알림 (실시간 토스트가 type='ops_booking' 을 구독)
    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT ur.user_id,
           '입금 기한 경과 예약',
           format('%s %s · %s · %s명 · %s원 — 입금 기한이 지났습니다.',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999')),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    -- 예약자 안내 알림
    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '입금 기한이 지났습니다',
            format('%s %s 예약(%s원)의 입금 기한이 지났습니다. 입금 후 상담이 확정됩니다. 문의가 필요하면 연락 주세요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999')),
            'booking_overdue',
            r.id);

    UPDATE public.bookings SET overdue_notified_at = now() WHERE id = r.id;
    notified_count := notified_count + 1;
  END LOOP;
  RETURN notified_count;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_overdue_unpaid_bookings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_overdue_unpaid_bookings() TO service_role;