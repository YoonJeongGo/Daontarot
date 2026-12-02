
-- 1) Revoke direct execute on private SECURITY DEFINER helpers
REVOKE EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION private.get_booked_slots(uuid, date, time, time) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION private.get_tarotist_booking_stats(uuid) FROM anon, authenticated, PUBLIC;

-- 2) Revoke USAGE on private schema from client roles
REVOKE USAGE ON SCHEMA private FROM anon, authenticated, PUBLIC;

-- 3) Convert public wrappers to SECURITY DEFINER (owned by postgres) with locked search_path,
--    so the only callable path remains the public wrapper while still reaching private bodies.
CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date,
  _time_from time without time zone DEFAULT NULL,
  _time_to time without time zone DEFAULT NULL
)
RETURNS TABLE(booking_time time without time zone)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = private, public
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
SECURITY DEFINER
SET search_path = private, public
AS $$
  SELECT * FROM private.get_booked_slots(_tarotist_id, _booking_date, NULL, NULL);
$$;

CREATE OR REPLACE FUNCTION public.get_tarotist_booking_stats(_tarotist_id uuid)
RETURNS TABLE(total_bookings bigint, paid_bookings bigint, completed_bookings bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = private, public
AS $$
  SELECT * FROM private.get_tarotist_booking_stats(_tarotist_id);
$$;

ALTER FUNCTION public.get_booked_slots(uuid, date, time, time) OWNER TO postgres;
ALTER FUNCTION public.get_booked_slots(uuid, date) OWNER TO postgres;
ALTER FUNCTION public.get_tarotist_booking_stats(uuid) OWNER TO postgres;

-- 4) Re-establish minimal grants on the public wrappers
REVOKE ALL ON FUNCTION public.get_booked_slots(uuid, date, time, time) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_booked_slots(uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_tarotist_booking_stats(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) TO authenticated;
