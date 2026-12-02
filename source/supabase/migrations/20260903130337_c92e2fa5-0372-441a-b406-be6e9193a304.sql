CREATE TABLE public.ops_dashboard_events (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.ops_dashboard_events TO anon;
GRANT ALL ON public.ops_dashboard_events TO service_role;

ALTER TABLE public.ops_dashboard_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can observe safe ops dashboard events"
  ON public.ops_dashboard_events FOR SELECT TO anon, authenticated
  USING (true);

CREATE INDEX idx_ops_dashboard_events_occurred_at
  ON public.ops_dashboard_events (occurred_at DESC);

CREATE OR REPLACE FUNCTION public.emit_ops_dashboard_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.ops_dashboard_events (event_type)
  VALUES (
    CASE
      WHEN TG_OP = 'INSERT' THEN 'alert_created'
      WHEN TG_OP = 'DELETE' THEN 'alert_deleted'
      ELSE 'alert_updated'
    END
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.emit_ops_dashboard_event() FROM anon, authenticated;

DROP TRIGGER IF EXISTS emit_ops_dashboard_event_on_alert ON public.config_fallback_alerts;
CREATE TRIGGER emit_ops_dashboard_event_on_alert
  AFTER INSERT OR UPDATE OR DELETE ON public.config_fallback_alerts
  FOR EACH ROW EXECUTE FUNCTION public.emit_ops_dashboard_event();

ALTER PUBLICATION supabase_realtime ADD TABLE public.ops_dashboard_events;