-- Create private schema not exposed via PostgREST API
CREATE SCHEMA IF NOT EXISTS private;
GRANT USAGE ON SCHEMA private TO anon, authenticated;

-- ============================================================
-- 1) has_role: move to private schema, update all RLS policies
-- ============================================================
CREATE OR REPLACE FUNCTION private.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role
  )
$$;

REVOKE EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) TO anon, authenticated;

-- Recreate dependent RLS policies to point to private.has_role
-- app_settings
DROP POLICY IF EXISTS "Admins can delete app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Admins can insert app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Admins can update app settings" ON public.app_settings;
CREATE POLICY "Admins can delete app settings" ON public.app_settings
  FOR DELETE USING (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins can insert app settings" ON public.app_settings
  FOR INSERT WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins can update app settings" ON public.app_settings
  FOR UPDATE USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- bookings
DROP POLICY IF EXISTS "Admins can update all bookings" ON public.bookings;
DROP POLICY IF EXISTS "Admins can view all bookings" ON public.bookings;
CREATE POLICY "Admins can update all bookings" ON public.bookings
  FOR UPDATE USING (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins can view all bookings" ON public.bookings
  FOR SELECT USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- notifications
DROP POLICY IF EXISTS "Admins can insert notifications" ON public.notifications;
DROP POLICY IF EXISTS "Admins can view all notifications" ON public.notifications;
CREATE POLICY "Admins can insert notifications" ON public.notifications
  FOR INSERT WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Admins can view all notifications" ON public.notifications
  FOR SELECT USING (private.has_role(auth.uid(), 'admin'::public.app_role));

-- payment_settings
DROP POLICY IF EXISTS "Admins can manage payment settings" ON public.payment_settings;
CREATE POLICY "Admins can manage payment settings" ON public.payment_settings
  FOR ALL USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- user_roles
DROP POLICY IF EXISTS "Admins can manage roles" ON public.user_roles;
CREATE POLICY "Admins can manage roles" ON public.user_roles
  FOR ALL USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

-- Now safe to drop the public.has_role
DROP FUNCTION IF EXISTS public.has_role(uuid, public.app_role);

-- ============================================================
-- 2) get_booked_slots: move SECURITY DEFINER body to private,
--    expose SECURITY INVOKER wrappers in public
-- ============================================================
DROP FUNCTION IF EXISTS public.get_booked_slots(uuid, date);
DROP FUNCTION IF EXISTS public.get_booked_slots(uuid, date, time, time);

CREATE OR REPLACE FUNCTION private.get_booked_slots(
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

REVOKE EXECUTE ON FUNCTION private.get_booked_slots(uuid, date, time, time) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.get_booked_slots(uuid, date, time, time) TO anon, authenticated;

-- Public SECURITY INVOKER wrappers (callable via PostgREST)
CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date
)
RETURNS TABLE(booking_time time)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT * FROM private.get_booked_slots(_tarotist_id, _booking_date, NULL, NULL);
$$;

CREATE OR REPLACE FUNCTION public.get_booked_slots(
  _tarotist_id uuid,
  _booking_date date,
  _time_from time DEFAULT NULL,
  _time_to time DEFAULT NULL
)
RETURNS TABLE(booking_time time)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT * FROM private.get_booked_slots(_tarotist_id, _booking_date, _time_from, _time_to);
$$;

REVOKE EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booked_slots(uuid, date, time, time) TO anon, authenticated;

-- ============================================================
-- 3) get_tarotist_booking_stats: same pattern
-- ============================================================
DROP FUNCTION IF EXISTS public.get_tarotist_booking_stats(uuid);

CREATE OR REPLACE FUNCTION private.get_tarotist_booking_stats(_tarotist_id uuid)
RETURNS TABLE(total_bookings bigint, paid_bookings bigint, completed_bookings bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COUNT(*)::bigint AS total_bookings,
    COUNT(*) FILTER (WHERE status IN ('confirmed','completed'))::bigint AS paid_bookings,
    COUNT(*) FILTER (WHERE status = 'completed')::bigint AS completed_bookings
  FROM public.bookings
  WHERE tarotist_id = _tarotist_id
    AND EXISTS (
      SELECT 1 FROM public.tarotists t
      WHERE t.id = _tarotist_id AND t.user_id = auth.uid()
    );
$$;

REVOKE EXECUTE ON FUNCTION private.get_tarotist_booking_stats(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.get_tarotist_booking_stats(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_tarotist_booking_stats(_tarotist_id uuid)
RETURNS TABLE(total_bookings bigint, paid_bookings bigint, completed_bookings bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT * FROM private.get_tarotist_booking_stats(_tarotist_id);
$$;

REVOKE EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) TO authenticated;