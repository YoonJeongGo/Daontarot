DROP POLICY IF EXISTS "Admins can read access events" ON public.admin_access_events;
CREATE POLICY "Admins can read access events"
ON public.admin_access_events
FOR SELECT
TO authenticated
USING (private.has_role(auth.uid(), 'admin'::app_role));