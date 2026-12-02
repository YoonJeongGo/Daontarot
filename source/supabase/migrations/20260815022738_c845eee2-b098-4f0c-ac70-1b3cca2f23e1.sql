ALTER TABLE public.config_fallback_alerts
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS status_note text,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_by uuid,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.config_fallback_alerts
  DROP CONSTRAINT IF EXISTS config_fallback_alerts_status_check;
ALTER TABLE public.config_fallback_alerts
  ADD CONSTRAINT config_fallback_alerts_status_check
  CHECK (status IN ('open','in_progress','resolved'));

CREATE INDEX IF NOT EXISTS idx_config_fallback_alerts_status
  ON public.config_fallback_alerts (status, created_at DESC);

DROP POLICY IF EXISTS "Admins can update fallback alert status" ON public.config_fallback_alerts;
CREATE POLICY "Admins can update fallback alert status"
  ON public.config_fallback_alerts FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

GRANT UPDATE ON public.config_fallback_alerts TO authenticated;

DROP TRIGGER IF EXISTS update_config_fallback_alerts_updated_at ON public.config_fallback_alerts;
CREATE TRIGGER update_config_fallback_alerts_updated_at
  BEFORE UPDATE ON public.config_fallback_alerts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.config_fallback_alert_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id uuid NOT NULL REFERENCES public.config_fallback_alerts(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  note text,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.config_fallback_alert_status_history TO authenticated;
GRANT ALL ON public.config_fallback_alert_status_history TO service_role;

ALTER TABLE public.config_fallback_alert_status_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view fallback alert status history" ON public.config_fallback_alert_status_history;
CREATE POLICY "Admins can view fallback alert status history"
  ON public.config_fallback_alert_status_history FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

CREATE INDEX IF NOT EXISTS idx_cfa_status_history_alert
  ON public.config_fallback_alert_status_history (alert_id, changed_at DESC);

CREATE OR REPLACE FUNCTION public.log_config_fallback_alert_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'resolved' AND NEW.resolved_at IS NULL THEN
      NEW.resolved_at := now();
    ELSIF NEW.status <> 'resolved' THEN
      NEW.resolved_at := NULL;
    END IF;
    NEW.updated_by := auth.uid();
    INSERT INTO public.config_fallback_alert_status_history (alert_id, from_status, to_status, note, changed_by)
    VALUES (NEW.id, OLD.status, NEW.status, NEW.status_note, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_config_fallback_alert_status ON public.config_fallback_alerts;
CREATE TRIGGER trg_config_fallback_alert_status
  BEFORE UPDATE ON public.config_fallback_alerts
  FOR EACH ROW EXECUTE FUNCTION public.log_config_fallback_alert_status();