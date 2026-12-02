
DROP TRIGGER IF EXISTS trg_app_settings_audit ON public.app_settings;
DROP FUNCTION IF EXISTS public.log_app_settings_change();

CREATE OR REPLACE FUNCTION private.log_app_settings_change()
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

REVOKE ALL ON FUNCTION private.log_app_settings_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_app_settings_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION private.log_app_settings_change();
