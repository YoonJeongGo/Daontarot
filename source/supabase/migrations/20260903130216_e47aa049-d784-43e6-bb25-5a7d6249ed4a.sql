REVOKE EXECUTE ON FUNCTION public.claim_cleanup_alert_email(uuid, text[]) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_payment_webhook_events() FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.finish_cleanup_alert_email(uuid, boolean, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.get_tarotist_booking_stats(uuid) FROM authenticated;