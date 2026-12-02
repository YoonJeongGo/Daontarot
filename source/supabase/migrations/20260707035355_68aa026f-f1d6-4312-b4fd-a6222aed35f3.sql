-- Restrict app_settings realtime/SELECT exposure to a whitelist of
-- non-sensitive operational keys. Supabase Realtime honors RLS per row,
-- so any authenticated user who cannot SELECT a row will not receive
-- change events for it either. This closes the "authenticated users
-- receive realtime change events for ALL rows" exposure and ensures any
-- future key added to app_settings is private by default until it is
-- explicitly added to the whitelist below.

DROP POLICY IF EXISTS "Authenticated users can view app settings" ON public.app_settings;

CREATE POLICY "Authenticated users can view safe app settings"
ON public.app_settings
FOR SELECT
TO authenticated
USING (
  key IN (
    'booking_blocking_statuses',
    'consultation_priority_policy'
  )
);