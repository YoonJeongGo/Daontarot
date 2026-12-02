REVOKE ALL ON FUNCTION public.claim_cleanup_alert_email(uuid, text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_cleanup_alert_email(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_cleanup_alert_email(uuid, text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_cleanup_alert_email(uuid, boolean, text) TO authenticated, service_role;