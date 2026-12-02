
-- Audit log table for app_settings changes
CREATE TABLE public.app_settings_audit (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  key TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('INSERT','UPDATE','DELETE')),
  old_value JSONB,
  new_value JSONB,
  changed_by UUID,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.app_settings_audit TO authenticated;
GRANT ALL ON public.app_settings_audit TO service_role;

ALTER TABLE public.app_settings_audit ENABLE ROW LEVEL SECURITY;

-- Admin-only read; writes only via SECURITY DEFINER trigger (service_role bypasses RLS)
CREATE POLICY "Admins can view app_settings audit"
  ON public.app_settings_audit
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'));

CREATE INDEX idx_app_settings_audit_key_changed_at
  ON public.app_settings_audit (key, changed_at DESC);

-- Trigger function: records every change to app_settings
CREATE OR REPLACE FUNCTION public.log_app_settings_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    INSERT INTO public.app_settings_audit (key, operation, old_value, new_value, changed_by)
    VALUES (NEW.key, 'INSERT', NULL, NEW.value, auth.uid());
    RETURN NEW;
  ELSIF (TG_OP = 'UPDATE') THEN
    IF NEW.value IS DISTINCT FROM OLD.value OR NEW.key IS DISTINCT FROM OLD.key THEN
      INSERT INTO public.app_settings_audit (key, operation, old_value, new_value, changed_by)
      VALUES (NEW.key, 'UPDATE', OLD.value, NEW.value, auth.uid());
    END IF;
    RETURN NEW;
  ELSIF (TG_OP = 'DELETE') THEN
    INSERT INTO public.app_settings_audit (key, operation, old_value, new_value, changed_by)
    VALUES (OLD.key, 'DELETE', OLD.value, NULL, auth.uid());
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_app_settings_audit ON public.app_settings;
CREATE TRIGGER trg_app_settings_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.log_app_settings_change();
