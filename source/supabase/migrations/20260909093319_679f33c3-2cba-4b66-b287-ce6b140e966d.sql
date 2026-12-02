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
SECURITY INVOKER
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
  ORDER BY payment_due_at ASC
  LIMIT 200;
$$;

REVOKE EXECUTE ON FUNCTION public.list_overdue_unpaid_bookings(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_overdue_unpaid_bookings(integer) TO authenticated;