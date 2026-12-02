CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date
)
RETURNS TABLE(booking_time time)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.booking_time
  FROM public.bookings b
  WHERE b.tarotist_id = _tarotist_id
    AND b.booking_date = _booking_date
    AND b.status IN ('pending_payment', 'confirmed');
$$;

GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated;