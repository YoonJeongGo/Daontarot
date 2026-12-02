DROP POLICY IF EXISTS "Admins can view cleanup alert emails" ON public.cleanup_alert_emails;
CREATE POLICY "Admins can view cleanup alert emails"
  ON public.cleanup_alert_emails FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can view fallback alert status history" ON public.config_fallback_alert_status_history;
CREATE POLICY "Admins can view fallback alert status history"
  ON public.config_fallback_alert_status_history FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can view config fallback alerts" ON public.config_fallback_alerts;
CREATE POLICY "Admins can view config fallback alerts"
  ON public.config_fallback_alerts FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can insert fallback alerts" ON public.config_fallback_alerts;
CREATE POLICY "Admins can insert fallback alerts"
  ON public.config_fallback_alerts FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can update fallback alert status" ON public.config_fallback_alerts;
CREATE POLICY "Admins can update fallback alert status"
  ON public.config_fallback_alerts FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can delete fallback alerts" ON public.config_fallback_alerts;
CREATE POLICY "Admins can delete fallback alerts"
  ON public.config_fallback_alerts FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can view cleanup logs" ON public.payment_webhook_cleanup_logs;
CREATE POLICY "Admins can view cleanup logs"
  ON public.payment_webhook_cleanup_logs FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Admins can view payment webhook events" ON public.payment_webhook_events;
CREATE POLICY "Admins can view payment webhook events"
  ON public.payment_webhook_events FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));

REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM authenticated;