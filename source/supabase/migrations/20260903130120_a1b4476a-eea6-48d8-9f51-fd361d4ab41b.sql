GRANT DELETE ON public.config_fallback_alerts TO authenticated;

DROP POLICY IF EXISTS "Admins can delete fallback alerts" ON public.config_fallback_alerts;
CREATE POLICY "Admins can delete fallback alerts"
  ON public.config_fallback_alerts FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));