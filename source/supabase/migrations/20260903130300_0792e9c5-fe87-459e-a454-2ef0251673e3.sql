GRANT INSERT ON public.config_fallback_alerts TO authenticated;

DROP POLICY IF EXISTS "Admins can insert fallback alerts" ON public.config_fallback_alerts;
CREATE POLICY "Admins can insert fallback alerts"
  ON public.config_fallback_alerts FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));