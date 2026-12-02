CREATE TABLE IF NOT EXISTS public.cleanup_alert_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  log_id uuid NOT NULL UNIQUE,
  recipients text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending',
  error_message text,
  claimed_by uuid,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.cleanup_alert_emails TO authenticated;
GRANT ALL ON public.cleanup_alert_emails TO service_role;

ALTER TABLE public.cleanup_alert_emails ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view cleanup alert emails" ON public.cleanup_alert_emails;
CREATE POLICY "Admins can view cleanup alert emails"
ON public.cleanup_alert_emails FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role));

DROP TRIGGER IF EXISTS update_cleanup_alert_emails_updated_at ON public.cleanup_alert_emails;
CREATE TRIGGER update_cleanup_alert_emails_updated_at
BEFORE UPDATE ON public.cleanup_alert_emails
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Atomically claim an alert email send for a given cleanup run (log_id).
CREATE OR REPLACE FUNCTION public.claim_cleanup_alert_email(_log_id uuid, _recipients text[])
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_claimed boolean;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only admins can claim cleanup alert emails';
  END IF;

  INSERT INTO public.cleanup_alert_emails (log_id, recipients, status, claimed_by)
  VALUES (_log_id, COALESCE(_recipients, '{}'), 'sending', auth.uid())
  ON CONFLICT (log_id) DO NOTHING;

  GET DIAGNOSTICS v_claimed = ROW_COUNT;

  -- allow retry when a previous attempt failed
  IF NOT v_claimed THEN
    UPDATE public.cleanup_alert_emails
    SET status = 'sending', recipients = COALESCE(_recipients, '{}'), claimed_by = auth.uid(), error_message = NULL
    WHERE log_id = _log_id AND status = 'failed';
    GET DIAGNOSTICS v_claimed = ROW_COUNT;
  END IF;

  RETURN v_claimed;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_cleanup_alert_email(_log_id uuid, _ok boolean, _error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only admins can update cleanup alert emails';
  END IF;

  UPDATE public.cleanup_alert_emails
  SET status = CASE WHEN _ok THEN 'sent' ELSE 'failed' END,
      sent_at = CASE WHEN _ok THEN now() ELSE sent_at END,
      error_message = _error
  WHERE log_id = _log_id;
END;
$$;