DO $$ BEGIN
  CREATE TYPE public.payment_status AS ENUM ('unpaid', 'paid', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_status public.payment_status NOT NULL DEFAULT 'unpaid',
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz,
  ADD COLUMN IF NOT EXISTS refund_note text;

UPDATE public.bookings
SET payment_status = CASE
  WHEN COALESCE(refund_amount, 0) > 0 THEN 'refunded'::public.payment_status
  WHEN paid_at IS NOT NULL THEN 'paid'::public.payment_status
  ELSE 'unpaid'::public.payment_status
END,
refunded_at = CASE WHEN COALESCE(refund_amount, 0) > 0 THEN COALESCE(cancelled_at, updated_at) ELSE refunded_at END;

CREATE OR REPLACE FUNCTION public.sync_booking_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.payment_status = 'refunded' THEN
    IF NEW.refunded_at IS NULL THEN
      NEW.refunded_at := now();
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.paid_at IS NOT NULL THEN
    NEW.payment_status := 'paid';
  ELSE
    NEW.payment_status := 'unpaid';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_booking_payment_status_trg ON public.bookings;
CREATE TRIGGER sync_booking_payment_status_trg
BEFORE INSERT OR UPDATE ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.sync_booking_payment_status();

CREATE OR REPLACE FUNCTION public.set_booking_payment_status(
  _booking_id uuid,
  _status text,
  _refund_amount integer DEFAULT NULL,
  _note text DEFAULT NULL
)
RETURNS TABLE(id uuid, payment_status text, refund_amount integer, refunded_at timestamptz, paid_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION '관리자만 결제 상태를 변경할 수 있습니다';
  END IF;

  IF _status NOT IN ('unpaid', 'paid', 'refunded') THEN
    RAISE EXCEPTION '알 수 없는 결제 상태입니다: %', _status;
  END IF;

  RETURN QUERY
  UPDATE public.bookings b
  SET
    payment_status = _status::public.payment_status,
    paid_at = CASE
      WHEN _status = 'paid' THEN COALESCE(b.paid_at, now())
      WHEN _status = 'unpaid' THEN NULL
      ELSE b.paid_at
    END,
    refunded_at = CASE WHEN _status = 'refunded' THEN COALESCE(b.refunded_at, now()) ELSE NULL END,
    refund_amount = CASE
      WHEN _status = 'refunded' THEN COALESCE(_refund_amount, b.refund_amount, b.price)
      ELSE NULL
    END,
    refund_note = CASE WHEN _status = 'refunded' THEN _note ELSE NULL END
  WHERE b.id = _booking_id
  RETURNING b.id, b.payment_status::text, b.refund_amount, b.refunded_at, b.paid_at;
END;
$$;

REVOKE ALL ON FUNCTION public.set_booking_payment_status(uuid, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_booking_payment_status(uuid, text, integer, text) TO authenticated;

DROP FUNCTION IF EXISTS public.list_booking_ops_rows(date, date, text[], integer);
CREATE FUNCTION public.list_booking_ops_rows(_from date, _to date, _statuses text[] DEFAULT NULL::text[], _limit integer DEFAULT 200)
RETURNS TABLE(id uuid, booking_date date, booking_time time without time zone, duration_min integer, party_size integer, price integer, status text, paid_at timestamp with time zone, depositor_name text, tarotist_name text, created_at timestamp with time zone, payment_status text, refund_amount integer, refunded_at timestamp with time zone)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT b.id, b.booking_date, b.booking_time, b.duration_min, b.party_size,
         b.price, b.status::text, b.paid_at, b.depositor_name, t.name, b.created_at,
         b.payment_status::text, b.refund_amount, b.refunded_at
  FROM public.bookings b
  LEFT JOIN public.tarotists t ON t.id = b.tarotist_id
  WHERE (public.has_role(auth.uid(), 'admin'::app_role)
         OR public.has_role(auth.uid(), 'ops_viewer'::app_role))
    AND b.booking_date >= _from
    AND b.booking_date <= _to
    AND (_statuses IS NULL OR b.status::text = ANY(_statuses))
  ORDER BY b.booking_date DESC, b.booking_time DESC
  LIMIT GREATEST(1, LEAST(COALESCE(_limit, 200), 1000));
$$;

DROP FUNCTION IF EXISTS public.get_booking_ops_stats(date, date, text[]);
CREATE FUNCTION public.get_booking_ops_stats(_from date, _to date, _statuses text[] DEFAULT NULL::text[])
RETURNS TABLE(total_bookings bigint, total_guests bigint, confirmed_bookings bigint, completed_bookings bigint, cancelled_bookings bigint, pending_bookings bigint, unpaid_bookings bigint, unpaid_amount bigint, paid_amount bigint, confirm_rate numeric, refunded_bookings bigint, refunded_amount bigint)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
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
    count(*) FILTER (WHERE payment_status = 'unpaid' AND status <> 'cancelled')::bigint,
    COALESCE(sum(price) FILTER (WHERE payment_status = 'unpaid' AND status <> 'cancelled'), 0)::bigint,
    COALESCE(sum(price) FILTER (WHERE payment_status = 'paid'), 0)::bigint,
    CASE WHEN count(*) FILTER (WHERE status <> 'cancelled') = 0 THEN 0
         ELSE round(
           100.0 * count(*) FILTER (WHERE status IN ('confirmed','completed'))
           / count(*) FILTER (WHERE status <> 'cancelled'), 1)
    END,
    count(*) FILTER (WHERE payment_status = 'refunded')::bigint,
    COALESCE(sum(COALESCE(refund_amount, 0)) FILTER (WHERE payment_status = 'refunded'), 0)::bigint
  FROM scoped;
$$;