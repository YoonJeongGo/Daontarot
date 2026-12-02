CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date,
  _time_from time DEFAULT NULL,
  _time_to time DEFAULT NULL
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
    AND b.status IN ('pending_payment', 'confirmed')
    AND (_time_from IS NULL OR b.booking_time >= _time_from)
    AND (_time_to IS NULL OR b.booking_time <= _time_to);
$$;

GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) TO anon, authenticated;