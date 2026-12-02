REVOKE ALL ON FUNCTION private.cleanup_payment_webhook_events(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_payment_webhook_events() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cleanup_payment_webhook_events() TO authenticated;