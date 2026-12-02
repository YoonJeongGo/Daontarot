-- These RPCs are called with the signed-in user's token, never the service role.
REVOKE EXECUTE ON FUNCTION public.get_booking_ops_stats(date, date, text[]) FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.list_booking_ops_rows(date, date, text[], integer) FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.list_unpaid_aging(integer) FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.my_permissions() FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.report_booking_deposit(uuid, text, text) FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.set_booking_cancel_reason(uuid, text) FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.set_booking_payment_status(uuid, text, integer, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_booking_ops_stats(date, date, text[]), public.list_booking_ops_rows(date, date, text[], integer), public.list_unpaid_aging(integer), public.my_permissions(), public.report_booking_deposit(uuid, text, text), public.set_booking_cancel_reason(uuid, text), public.set_booking_payment_status(uuid, text, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.report_booking_deposit(_booking_id uuid, _depositor_name text, _memo text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, status text, payment_status text, paid_at timestamp with time zone, depositor_name text, already_reported boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  b public.bookings;
  name_clean text := NULLIF(btrim(coalesce(_depositor_name, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다';
  END IF;
  SELECT * INTO b FROM public.bookings WHERE bookings.id = _booking_id;
  IF b.id IS NULL OR b.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다';
  END IF;
  IF b.status = 'cancelled' THEN
    RAISE EXCEPTION '취소된 예약에는 입금 보고를 할 수 없습니다';
  END IF;
  IF name_clean IS NULL OR char_length(name_clean) > 30 THEN
    RAISE EXCEPTION '입금자명을 1~30자로 입력해주세요';
  END IF;
  IF b.paid_at IS NOT NULL THEN
    RETURN QUERY SELECT b.id, b.status::text, b.payment_status::text, b.paid_at,
           COALESCE(b.depositor_name, name_clean), true;
    RETURN;
  END IF;
  RETURN QUERY
  UPDATE public.bookings t
  SET depositor_name = name_clean,
      memo = COALESCE(NULLIF(btrim(coalesce(_memo, '')), ''), t.memo),
      paid_at = now(), payment_status = 'paid'::public.payment_status,
      status = CASE WHEN t.status = 'pending_payment' THEN 'confirmed'::booking_status ELSE t.status END
  WHERE t.id = _booking_id AND t.paid_at IS NULL
  RETURNING t.id, t.status::text, t.payment_status::text, t.paid_at, t.depositor_name, false;
END;
$function$;