ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS cancel_reason text;

-- 관리자 전용: 기한 경과/취소 예약의 취소 사유 입력
CREATE OR REPLACE FUNCTION public.set_booking_cancel_reason(_booking_id uuid, _reason text)
RETURNS TABLE(id uuid, cancel_reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION '관리자만 취소 사유를 입력할 수 있습니다';
  END IF;
  IF _reason IS NOT NULL AND char_length(_reason) > 500 THEN
    RAISE EXCEPTION '취소 사유는 500자 이내로 입력해주세요';
  END IF;

  RETURN QUERY
  UPDATE public.bookings b
  SET cancel_reason = NULLIF(btrim(coalesce(_reason, '')), '')
  WHERE b.id = _booking_id
  RETURNING b.id, b.cancel_reason;
END;
$$;

REVOKE ALL ON FUNCTION public.set_booking_cancel_reason(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_booking_cancel_reason(uuid, text) TO authenticated;

-- 입금 대기 접수 → 기한 경과까지의 소요 시간 집계 (관리자/운영자)
CREATE OR REPLACE FUNCTION public.list_unpaid_aging(_days integer DEFAULT 30)
RETURNS TABLE(
  id uuid,
  booking_date date,
  booking_time time without time zone,
  price integer,
  status text,
  payment_status text,
  created_at timestamptz,
  payment_due_at timestamptz,
  paid_at timestamptz,
  auto_cancelled_at timestamptz,
  cancel_reason text,
  depositor_name text,
  tarotist_name text,
  hours_to_resolution numeric
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.id, b.booking_date, b.booking_time, b.price, b.status::text,
         b.payment_status::text, b.created_at, b.payment_due_at, b.paid_at,
         b.auto_cancelled_at, b.cancel_reason, b.depositor_name, t.name,
         ROUND(EXTRACT(EPOCH FROM (
           COALESCE(b.auto_cancelled_at, b.cancelled_at, b.paid_at, now()) - b.created_at
         )) / 3600.0, 2)
  FROM public.bookings b
  LEFT JOIN public.tarotists t ON t.id = b.tarotist_id
  WHERE (public.has_role(auth.uid(), 'admin'::app_role)
         OR public.has_role(auth.uid(), 'ops_viewer'::app_role))
    AND b.created_at >= now() - make_interval(days => GREATEST(1, LEAST(COALESCE(_days, 30), 365)))
    AND (b.payment_due_at IS NOT NULL OR b.payment_status = 'unpaid')
  ORDER BY b.created_at DESC
  LIMIT 500;
$$;

REVOKE ALL ON FUNCTION public.list_unpaid_aging(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_unpaid_aging(integer) TO authenticated;

-- 예약 상태 변경 시 예약자에게 자동 안내 알림
CREATE OR REPLACE FUNCTION public.notify_booking_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  label text;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  label := CASE NEW.status::text
    WHEN 'pending_payment' THEN '입금 대기'
    WHEN 'confirmed' THEN '예약 확정'
    WHEN 'completed' THEN '상담 완료'
    WHEN 'cancelled' THEN '예약 취소'
    ELSE NEW.status::text
  END;

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  VALUES (
    NEW.user_id,
    format('예약 상태가 %s(으)로 변경됐어요', label),
    format('%s %s 예약(%s원)이 %s 상태로 변경됐습니다.%s',
           NEW.booking_date, to_char(NEW.booking_time, 'HH24:MI'),
           to_char(NEW.price, 'FM999,999,999'), label,
           CASE WHEN NEW.status::text = 'cancelled' AND NEW.cancel_reason IS NOT NULL
                THEN ' 사유: ' || NEW.cancel_reason ELSE '' END),
    'booking_status',
    NEW.id
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_booking_status_change_trg ON public.bookings;
CREATE TRIGGER notify_booking_status_change_trg
AFTER UPDATE OF status ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.notify_booking_status_change();

-- 예약자 입금 보고를 관리자 입금 확인과 동일한 결제 상태 처리로 통합
CREATE OR REPLACE FUNCTION public.report_booking_deposit(
  _booking_id uuid,
  _depositor_name text,
  _memo text DEFAULT NULL
)
RETURNS TABLE(id uuid, status text, payment_status text, paid_at timestamptz, depositor_name text, already_reported boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  b public.bookings;
  name_clean text := NULLIF(btrim(coalesce(_depositor_name, '')), '');
BEGIN
  SELECT * INTO b FROM public.bookings WHERE bookings.id = _booking_id;
  IF b.id IS NULL OR b.user_id <> auth.uid() THEN
    RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다';
  END IF;
  IF b.status = 'cancelled' THEN
    RAISE EXCEPTION '취소된 예약에는 입금 보고를 할 수 없습니다';
  END IF;
  IF name_clean IS NULL OR char_length(name_clean) > 30 THEN
    RAISE EXCEPTION '입금자명을 1~30자로 입력해주세요';
  END IF;

  IF b.paid_at IS NOT NULL THEN
    RETURN QUERY
    SELECT b.id, b.status::text, b.payment_status::text, b.paid_at,
           COALESCE(b.depositor_name, name_clean), true;
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.bookings t
  SET depositor_name = name_clean,
      memo = COALESCE(NULLIF(btrim(coalesce(_memo, '')), ''), t.memo),
      paid_at = now(),
      payment_status = 'paid'::public.payment_status,
      status = CASE WHEN t.status = 'pending_payment' THEN 'confirmed'::booking_status ELSE t.status END
  WHERE t.id = _booking_id AND t.paid_at IS NULL
  RETURNING t.id, t.status::text, t.payment_status::text, t.paid_at, t.depositor_name, false;
END;
$$;

REVOKE ALL ON FUNCTION public.report_booking_deposit(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_booking_deposit(uuid, text, text) TO authenticated;