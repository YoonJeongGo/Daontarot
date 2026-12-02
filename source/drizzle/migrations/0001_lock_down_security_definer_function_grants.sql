-- Trigger functions must never be callable directly through the API.
REVOKE EXECUTE ON FUNCTION public.notify_booking_status_change() FROM PUBLIC, anon, authenticated;

-- Defense in depth: admin/user-guarded SECURITY DEFINER functions must not be callable by anonymous users.
REVOKE EXECUTE ON FUNCTION public.get_booking_ops_stats(date, date, text[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_booking_ops_rows(date, date, text[], integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_unpaid_aging(integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_permissions() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.report_booking_deposit(uuid, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_booking_cancel_reason(uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_booking_payment_status(uuid, text, integer, text) FROM PUBLIC, anon;