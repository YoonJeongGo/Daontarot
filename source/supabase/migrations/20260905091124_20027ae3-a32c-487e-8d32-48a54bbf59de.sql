REVOKE ALL ON FUNCTION public.get_booking_ops_stats(date, date, text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_booking_ops_rows(date, date, text[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_booking_ops_stats(date, date, text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_booking_ops_rows(date, date, text[], integer) TO authenticated, service_role;