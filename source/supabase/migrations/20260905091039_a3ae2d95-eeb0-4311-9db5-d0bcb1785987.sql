ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS party_size integer NOT NULL DEFAULT 1;

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_party_size_check;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_party_size_check CHECK (party_size BETWEEN 1 AND 6);

CREATE OR REPLACE FUNCTION public.enforce_booking_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_price integer;
BEGIN
  IF private.has_role(auth.uid(), 'admin'::app_role) THEN
    RETURN NEW;
  END IF;

  SELECT t.price_30min INTO v_price FROM public.tarotists t WHERE t.id = NEW.tarotist_id;
  IF v_price IS NULL THEN
    RAISE EXCEPTION 'Unknown tarotist for booking';
  END IF;

  NEW.price := v_price
    * GREATEST(1, COALESCE(NEW.duration_min, 30) / 30)
    * GREATEST(1, COALESCE(NEW.party_size, 1));
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_booking_ops_stats(
  _from date,
  _to date,
  _statuses text[] DEFAULT NULL
)
RETURNS TABLE(
  total_bookings bigint,
  total_guests bigint,
  confirmed_bookings bigint,
  completed_bookings bigint,
  cancelled_bookings bigint,
  pending_bookings bigint,
  unpaid_bookings bigint,
  unpaid_amount bigint,
  paid_amount bigint,
  confirm_rate numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  WITH scoped AS (
    SELECT b.*
    FROM public.bookings b
    WHERE (public.has_role(auth.uid(), 'admin'::app_role)
           OR public.has_role(auth.uid(), 'ops_viewer'::app_role))
      AND b.booking_date >= _from
      AND b.booking_date <= _to
      AND (_statuses IS NULL OR b.status::text = ANY(_statuses))
  )
  SELECT
    count(*)::bigint,
    COALESCE(sum(party_size), 0)::bigint,
    count(*) FILTER (WHERE status = 'confirmed')::bigint,
    count(*) FILTER (WHERE status = 'completed')::bigint,
    count(*) FILTER (WHERE status = 'cancelled')::bigint,
    count(*) FILTER (WHERE status = 'pending_payment')::bigint,
    count(*) FILTER (WHERE paid_at IS NULL AND status <> 'cancelled')::bigint,
    COALESCE(sum(price) FILTER (WHERE paid_at IS NULL AND status <> 'cancelled'), 0)::bigint,
    COALESCE(sum(price) FILTER (WHERE paid_at IS NOT NULL), 0)::bigint,
    CASE WHEN count(*) FILTER (WHERE status <> 'cancelled') = 0 THEN 0
         ELSE round(
           100.0 * count(*) FILTER (WHERE status IN ('confirmed','completed'))
           / count(*) FILTER (WHERE status <> 'cancelled'), 1)
    END
  FROM scoped;
$function$;

CREATE OR REPLACE FUNCTION public.list_booking_ops_rows(
  _from date,
  _to date,
  _statuses text[] DEFAULT NULL,
  _limit integer DEFAULT 200
)
RETURNS TABLE(
  id uuid,
  booking_date date,
  booking_time time without time zone,
  duration_min integer,
  party_size integer,
  price integer,
  status text,
  paid_at timestamp with time zone,
  depositor_name text,
  tarotist_name text,
  created_at timestamp with time zone
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT b.id, b.booking_date, b.booking_time, b.duration_min, b.party_size,
         b.price, b.status::text, b.paid_at, b.depositor_name, t.name, b.created_at
  FROM public.bookings b
  LEFT JOIN public.tarotists t ON t.id = b.tarotist_id
  WHERE (public.has_role(auth.uid(), 'admin'::app_role)
         OR public.has_role(auth.uid(), 'ops_viewer'::app_role))
    AND b.booking_date >= _from
    AND b.booking_date <= _to
    AND (_statuses IS NULL OR b.status::text = ANY(_statuses))
  ORDER BY b.booking_date DESC, b.booking_time DESC
  LIMIT GREATEST(1, LEAST(COALESCE(_limit, 200), 1000));
$function$;

REVOKE ALL ON FUNCTION public.get_booking_ops_stats(date, date, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_booking_ops_rows(date, date, text[], integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_booking_ops_stats(date, date, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_booking_ops_rows(date, date, text[], integer) TO authenticated;