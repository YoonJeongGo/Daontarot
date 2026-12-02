
-- Restore public wrappers to SECURITY INVOKER
CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date,
  _time_from time without time zone DEFAULT NULL,
  _time_to time without time zone DEFAULT NULL
)
RETURNS TABLE(booking_time time without time zone)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT * FROM private.get_booked_slots(_tarotist_id, _booking_date, _time_from, _time_to);
$$;

CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date
)
RETURNS TABLE(booking_time time without time zone)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT * FROM private.get_booked_slots(_tarotist_id, _booking_date, NULL, NULL);
$$;

CREATE OR REPLACE FUNCTION public.get_tarotist_booking_stats(_tarotist_id uuid)
RETURNS TABLE(total_bookings bigint, paid_bookings bigint, completed_bookings bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT * FROM private.get_tarotist_booking_stats(_tarotist_id);
$$;

-- Re-grant minimal access required by INVOKER wrappers
GRANT USAGE ON SCHEMA private TO anon, authenticated;
GRANT EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION private.get_booked_slots(uuid, date, time, time) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION private.get_tarotist_booking_stats(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_booked_slots(uuid, date, time, time) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_booked_slots(uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_tarotist_booking_stats(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) TO authenticated;
