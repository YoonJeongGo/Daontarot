CREATE TABLE public.config_fallback_alerts (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  correlation_id text NOT NULL,
  scope text NOT NULL DEFAULT 'cleanup_alert_email_config',
  env_key text NOT NULL,
  raw_value text NOT NULL DEFAULT '',
  reason text NOT NULL,
  fallback_value text NOT NULL DEFAULT '',
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  channels_sent text[] NOT NULL DEFAULT '{}',
  notify_skipped text,
  notify_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX idx_config_fallback_alerts_created_at ON public.config_fallback_alerts (created_at DESC);
CREATE INDEX idx_config_fallback_alerts_correlation ON public.config_fallback_alerts (correlation_id);
CREATE INDEX idx_config_fallback_alerts_key ON public.config_fallback_alerts (env_key);

GRANT SELECT ON public.config_fallback_alerts TO authenticated;
GRANT ALL ON public.config_fallback_alerts TO service_role;

ALTER TABLE public.config_fallback_alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view config fallback alerts"
ON public.config_fallback_alerts
FOR SELECT
TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role));