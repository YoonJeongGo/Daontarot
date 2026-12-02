-- Complete only a claim owned by the authenticated administrator. Do not
-- acknowledge missing/finished claims or persist provider/DB error contents.
CREATE OR REPLACE FUNCTION public.finish_cleanup_alert_email(_log_id uuid, _ok boolean, _error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;
  IF _ok IS NULL THEN
    RAISE EXCEPTION 'cleanup_alert_finish_invalid';
  END IF;

  UPDATE public.cleanup_alert_emails
  SET status = CASE WHEN _ok THEN 'sent' ELSE 'failed' END,
      sent_at = CASE WHEN _ok THEN now() ELSE NULL END,
      error_message = CASE
        WHEN _ok THEN NULL
        WHEN _error ~ '^(no_email_provider|email_timeout|email_network_error|email_http_[45][0-9]{2}|email_send_failed)$' THEN _error
        ELSE 'email_send_failed'
      END
  WHERE log_id = _log_id AND status = 'sending' AND claimed_by = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'cleanup_alert_finish_conflict';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.finish_cleanup_alert_email(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finish_cleanup_alert_email(uuid, boolean, text) TO authenticated;
