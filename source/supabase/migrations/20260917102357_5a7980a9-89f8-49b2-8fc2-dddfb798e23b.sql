CREATE OR REPLACE FUNCTION public.set_booking_payment_status(_booking_id uuid, _status text, _refund_amount integer DEFAULT NULL::integer, _note text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, payment_status text, refund_amount integer, refunded_at timestamp with time zone, paid_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION '관리자만 결제 상태를 변경할 수 있습니다';
  END IF;

  IF _status NOT IN ('unpaid', 'paid', 'refunded') THEN
    RAISE EXCEPTION '알 수 없는 결제 상태입니다: %', _status;
  END IF;

  RETURN QUERY
  UPDATE public.bookings b
  SET
    payment_status = _status::public.payment_status,
    paid_at = CASE
      WHEN _status = 'paid' THEN COALESCE(b.paid_at, now())
      WHEN _status = 'unpaid' THEN NULL
      ELSE b.paid_at
    END,
    refunded_at = CASE WHEN _status = 'refunded' THEN COALESCE(b.refunded_at, now()) ELSE NULL END,
    refund_amount = CASE
      WHEN _status = 'refunded' THEN COALESCE(_refund_amount, b.refund_amount, b.price)
      ELSE NULL
    END,
    refund_note = CASE WHEN _status = 'refunded' THEN _note ELSE NULL END,
    -- 입금 확인 시 예약 상태도 확정으로 올리고, 미결제로 되돌리면 입금대기로 복귀한다.
    status = CASE
      WHEN _status = 'paid' AND b.status = 'pending_payment' THEN 'confirmed'::public.booking_status
      WHEN _status = 'unpaid' AND b.status = 'confirmed' THEN 'pending_payment'::public.booking_status
      ELSE b.status
    END
  WHERE b.id = _booking_id
  RETURNING b.id, b.payment_status::text, b.refund_amount, b.refunded_at, b.paid_at;
END;
$function$;