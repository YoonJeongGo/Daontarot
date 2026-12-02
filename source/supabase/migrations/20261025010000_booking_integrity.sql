-- REVIEW REQUIRED / NOT APPLIED to any hosted database.
-- Apply after Supabase history AND drizzle 0000..0003, before enabling the new
-- cancel_booking client. Existing overlapping rows must be investigated; this
-- migration intentionally fails instead of deleting or moving reservations.
BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- The existing unique index already reserves every non-cancelled row. Extend
-- that invariant to the whole interval (adjacent intervals remain allowed).
ALTER TABLE public.bookings ADD CONSTRAINT bookings_valid_duration
  CHECK (duration_min BETWEEN 30 AND 240 AND duration_min % 30 = 0) NOT VALID;
ALTER TABLE public.bookings VALIDATE CONSTRAINT bookings_valid_duration;
ALTER TABLE public.bookings ADD CONSTRAINT bookings_no_overlapping_active_interval
  EXCLUDE USING gist (
    tarotist_id WITH =,
    tsrange(booking_date + booking_time,
            booking_date + booking_time + duration_min * interval '1 minute', '[)') WITH &&
  ) WHERE (status <> 'cancelled'::public.booking_status);

-- Never suppress unrelated cancellation, deposit or administration writes.
-- Preserve the first request timestamp only for an otherwise identical request.
CREATE OR REPLACE FUNCTION private.bookings_dedupe_pending_reschedule()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.reschedule_status IS NOT DISTINCT FROM 'pending'
     AND OLD.reschedule_status IS NOT DISTINCT FROM 'pending'
     AND NEW.pending_reschedule_date IS NOT DISTINCT FROM OLD.pending_reschedule_date
     AND NEW.pending_reschedule_time IS NOT DISTINCT FROM OLD.pending_reschedule_time
     AND (to_jsonb(NEW) - ARRAY['reschedule_requested_at','updated_at'])
         = (to_jsonb(OLD) - ARRAY['reschedule_requested_at','updated_at']) THEN
    NEW.reschedule_requested_at := OLD.reschedule_requested_at;
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END $$;

-- Invoker is intentional: direct authenticated requests are constrained, while
-- audited SECURITY DEFINER RPCs execute as their owner. No client-set GUC bypass.
CREATE OR REPLACE FUNCTION private.guard_booking_client_write()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE allowed text[] := ARRAY['memo','contact_phone','pending_reschedule_date',
  'pending_reschedule_time','reschedule_requested_at','reschedule_status','updated_at'];
BEGIN
  IF current_user NOT IN ('anon','authenticated') OR private.has_role(auth.uid(), 'admin') THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL OR NEW.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the booking owner can change this booking';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending_payment' OR NEW.paid_at IS NOT NULL OR NEW.payment_status <> 'unpaid'
       OR NEW.refunded_at IS NOT NULL OR NEW.refund_amount IS NOT NULL
       OR NEW.refund_policy_applied IS NOT NULL OR NEW.refund_note IS NOT NULL
       OR NEW.cancelled_at IS NOT NULL OR NEW.auto_cancelled_at IS NOT NULL
       OR NEW.payment_provider IS NOT NULL OR NEW.payment_order_id IS NOT NULL
       OR NEW.payment_key IS NOT NULL OR NEW.payment_method_detail IS NOT NULL OR NEW.payment_receipt_url IS NOT NULL
       OR NEW.cancel_reason IS NOT NULL OR NEW.reschedule_status IS NOT NULL
       OR NEW.pending_reschedule_date IS NOT NULL OR NEW.pending_reschedule_time IS NOT NULL
       OR NEW.overdue_notified_at IS NOT NULL OR NEW.due_soon_notified_at IS NOT NULL THEN
      RAISE EXCEPTION 'Protected booking fields require an authorized RPC';
    END IF;
    NEW.created_at := now(); NEW.updated_at := now();
    NEW.payment_due_at := now() + interval '24 hours';
    RETURN NEW;
  END IF;
  IF OLD.status IN ('cancelled','completed') THEN
    RAISE EXCEPTION 'This booking can no longer be changed';
  END IF;
  IF OLD.paid_at IS NULL AND OLD.status = 'pending_payment' THEN
    allowed := allowed || ARRAY['booking_date','booking_time','depositor_name'];
  END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'Protected booking fields require an authorized RPC';
  END IF;
  IF NEW.reschedule_status IS DISTINCT FROM OLD.reschedule_status
     AND NEW.reschedule_status IS NOT NULL AND NEW.reschedule_status <> 'pending' THEN
    RAISE EXCEPTION 'Only an administrator can decide a reschedule request';
  END IF;
  IF NEW.reschedule_status = 'pending' THEN
    IF NEW.pending_reschedule_date IS NULL OR NEW.pending_reschedule_time IS NULL THEN
      RAISE EXCEPTION 'A reschedule request requires a date and time';
    END IF;
    NEW.reschedule_requested_at := CASE WHEN OLD.reschedule_status = 'pending'
      AND NEW.pending_reschedule_date IS NOT DISTINCT FROM OLD.pending_reschedule_date
      AND NEW.pending_reschedule_time IS NOT DISTINCT FROM OLD.pending_reschedule_time
      THEN OLD.reschedule_requested_at ELSE now() END;
  ELSIF NEW.reschedule_status IS NULL THEN
    IF NEW.pending_reschedule_date IS NOT NULL OR NEW.pending_reschedule_time IS NOT NULL THEN
      RAISE EXCEPTION 'A withdrawn request must clear its pending date and time';
    END IF;
    NEW.reschedule_requested_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_booking_client_write() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a_guard_booking_client_write BEFORE INSERT OR UPDATE ON public.bookings
FOR EACH ROW EXECUTE FUNCTION private.guard_booking_client_write();
DROP POLICY IF EXISTS "Users can delete their own bookings" ON public.bookings;
CREATE POLICY "Assigned tarotists can read their bookings" ON public.bookings
FOR SELECT TO authenticated USING (private.owns_tarotist(tarotist_id, auth.uid()));

CREATE OR REPLACE FUNCTION public.enforce_booking_slot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d date := NEW.booking_date; t time := NEW.booking_time; pending_changed boolean := false;
BEGIN
  IF NEW.status = 'cancelled' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    pending_changed := NEW.reschedule_status = 'pending' AND
      ROW(NEW.pending_reschedule_date,NEW.pending_reschedule_time,NEW.reschedule_status)
      IS DISTINCT FROM ROW(OLD.pending_reschedule_date,OLD.pending_reschedule_time,OLD.reschedule_status);
    IF NOT pending_changed AND ROW(NEW.tarotist_id,NEW.booking_date,NEW.booking_time,NEW.duration_min)
       IS NOT DISTINCT FROM ROW(OLD.tarotist_id,OLD.booking_date,OLD.booking_time,OLD.duration_min)
       AND OLD.status <> 'cancelled' THEN RETURN NEW; END IF;
  END IF;
  IF pending_changed THEN d := NEW.pending_reschedule_date; t := NEW.pending_reschedule_time; END IF;
  IF d IS NULL OR t IS NULL OR NEW.duration_min NOT BETWEEN 30 AND 240 OR NEW.duration_min % 30 <> 0 THEN
    RAISE EXCEPTION 'Invalid booking date, time or duration';
  END IF;
  IF (d + t) <= (now() AT TIME ZONE 'Asia/Seoul') THEN
    RAISE EXCEPTION 'Cannot book a slot in the past';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tarotists x WHERE x.id = NEW.tarotist_id AND x.is_active) THEN
    RAISE EXCEPTION 'This tarotist is not available';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.tarotist_availability a WHERE a.tarotist_id = NEW.tarotist_id
    AND a.is_active AND a.day_of_week = extract(dow FROM d)
    AND t >= a.start_time AND d + t + NEW.duration_min * interval '1 minute' <= d + a.end_time
    AND mod(extract(epoch FROM (t - a.start_time))::integer, a.slot_duration_min * 60) = 0
  ) THEN RAISE EXCEPTION 'Selected time is outside active availability'; END IF;
  IF EXISTS (SELECT 1 FROM public.bookings b WHERE b.tarotist_id = NEW.tarotist_id
    AND b.id <> NEW.id AND b.status <> 'cancelled'
    AND tsrange(b.booking_date + b.booking_time, b.booking_date + b.booking_time + b.duration_min * interval '1 minute','[)')
     && tsrange(d + t, d + t + NEW.duration_min * interval '1 minute','[)')) THEN
    RAISE EXCEPTION 'Selected time slot is no longer available';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS enforce_booking_slot_trg ON public.bookings;
CREATE TRIGGER enforce_booking_slot_trg BEFORE INSERT OR UPDATE ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.enforce_booking_slot();

CREATE OR REPLACE FUNCTION public.cancel_booking(_booking_id uuid)
RETURNS TABLE(id uuid, status text, refund_amount integer, refund_policy_applied text,
  cancelled_at timestamptz, hours_until_start numeric, already_cancelled boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b public.bookings; hours numeric; policy text; amount integer; was_cancelled boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '본인 예약만 취소할 수 있습니다'; END IF;
  SELECT * INTO b FROM public.bookings x WHERE x.id = _booking_id FOR UPDATE;
  IF b.id IS NULL OR (b.user_id IS DISTINCT FROM auth.uid() AND NOT private.has_role(auth.uid(),'admin')) THEN
    RAISE EXCEPTION '본인 예약만 취소할 수 있습니다';
  END IF;
  hours := extract(epoch FROM ((b.booking_date + b.booking_time) AT TIME ZONE 'Asia/Seoul' - now())) / 3600;
  was_cancelled := b.status = 'cancelled';
  -- A successful historical cancellation remains idempotent after the deadline.
  IF NOT was_cancelled THEN
    IF b.status = 'completed' THEN RAISE EXCEPTION '이미 완료된 예약은 취소할 수 없습니다'; END IF;
    IF hours < 24 THEN RAISE EXCEPTION '상담 시작 24시간 이내 예약은 취소할 수 없습니다.'; END IF;
    policy := CASE WHEN b.paid_at IS NULL THEN 'not_paid' ELSE 'full' END;
    amount := CASE WHEN b.paid_at IS NULL THEN 0 ELSE b.price END;
    UPDATE public.bookings x SET status = 'cancelled', cancelled_at = now(),
      refund_amount = amount, refund_policy_applied = policy,
      pending_reschedule_date = NULL, pending_reschedule_time = NULL,
      reschedule_requested_at = NULL, reschedule_status = NULL
    WHERE x.id = b.id RETURNING x.* INTO b;
    IF b.id IS NULL OR b.status <> 'cancelled' THEN
      RAISE EXCEPTION '예약 취소 결과를 확인하지 못했습니다';
    END IF;
  END IF;
  RETURN QUERY SELECT b.id, b.status::text, COALESCE(b.refund_amount,0),
    COALESCE(b.refund_policy_applied,CASE WHEN b.paid_at IS NULL THEN 'not_paid' ELSE 'none' END),
    b.cancelled_at, hours, was_cancelled;
END $$;
REVOKE ALL ON FUNCTION public.cancel_booking(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_booking(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.report_booking_deposit(_booking_id uuid, _depositor_name text, _memo text DEFAULT NULL)
RETURNS TABLE(id uuid,status text,payment_status text,paid_at timestamptz,depositor_name text,already_reported boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b public.bookings; name_clean text := NULLIF(btrim(coalesce(_depositor_name,'')),'');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다'; END IF;
  SELECT * INTO b FROM public.bookings x WHERE x.id = _booking_id FOR UPDATE;
  IF b.id IS NULL OR b.user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다'; END IF;
  IF b.status = 'cancelled' THEN RAISE EXCEPTION '취소된 예약에는 입금 보고를 할 수 없습니다'; END IF;
  IF name_clean IS NULL OR char_length(name_clean) > 30 THEN RAISE EXCEPTION '입금자명을 1~30자로 입력해주세요'; END IF;
  IF char_length(coalesce(_memo,'')) > 500 THEN RAISE EXCEPTION '메모는 500자 이내로 입력해주세요'; END IF;
  IF b.paid_at IS NOT NULL AND b.payment_status = 'paid' THEN
    -- Historical rows may still be pending after an earlier payment write.
    -- Retrying reconciles status while preserving the original payment facts.
    IF b.status = 'pending_payment' THEN
      UPDATE public.bookings x SET status = 'confirmed' WHERE x.id = b.id RETURNING x.* INTO b;
    END IF;
    RETURN QUERY SELECT b.id,b.status::text,b.payment_status::text,b.paid_at,b.depositor_name,true;
    RETURN;
  END IF;
  IF b.status NOT IN ('pending_payment','confirmed') OR b.payment_status = 'refunded' THEN
    RAISE EXCEPTION '현재 예약 상태에서는 입금 보고를 할 수 없습니다';
  END IF;
  UPDATE public.bookings x SET depositor_name = name_clean,
    memo = COALESCE(NULLIF(btrim(coalesce(_memo,'')),''),x.memo), paid_at = COALESCE(x.paid_at,now()),
    payment_status = 'paid', status = 'confirmed'
  WHERE x.id = b.id RETURNING x.* INTO b;
  IF b.id IS NULL OR b.paid_at IS NULL OR b.status <> 'confirmed' THEN
    RAISE EXCEPTION '입금 보고 결과를 확인하지 못했습니다';
  END IF;
  RETURN QUERY SELECT b.id,b.status::text,b.payment_status::text,b.paid_at,b.depositor_name,false;
END $$;
REVOKE ALL ON FUNCTION public.report_booking_deposit(uuid,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.report_booking_deposit(uuid,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.decide_booking_reschedule(_booking_id uuid, _approve boolean)
RETURNS SETOF public.bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b public.bookings;
BEGIN
  IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION '관리자만 변경 요청을 처리할 수 있습니다'; END IF;
  SELECT * INTO b FROM public.bookings x WHERE x.id = _booking_id FOR UPDATE;
  IF b.id IS NULL OR b.status IN ('cancelled','completed') THEN RAISE EXCEPTION '처리할 수 없는 예약입니다'; END IF;
  IF b.reschedule_status IS DISTINCT FROM 'pending' OR b.pending_reschedule_date IS NULL OR b.pending_reschedule_time IS NULL THEN
    RAISE EXCEPTION '대기 중인 변경 요청이 없습니다';
  END IF;
  RETURN QUERY UPDATE public.bookings x SET
    booking_date = CASE WHEN _approve THEN b.pending_reschedule_date ELSE b.booking_date END,
    booking_time = CASE WHEN _approve THEN b.pending_reschedule_time ELSE b.booking_time END,
    pending_reschedule_date = NULL, pending_reschedule_time = NULL,
    reschedule_status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END
  WHERE x.id = b.id RETURNING x.*;
END $$;
REVOKE ALL ON FUNCTION public.decide_booking_reschedule(uuid,boolean) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.decide_booking_reschedule(uuid,boolean) TO authenticated;

-- Existing callers request 30-minute consultations. Return every candidate start
-- overlapping an occupied interval, not just its exact starting timestamp.
CREATE OR REPLACE FUNCTION private.get_booked_slots(_tarotist_id uuid,_booking_date date,
  _time_from time DEFAULT NULL,_time_to time DEFAULT NULL)
RETURNS TABLE(booking_time time) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public,pg_temp AS $$
  SELECT s::time FROM generate_series(_booking_date::timestamp,
    _booking_date::timestamp + interval '23 hours 59 minutes',interval '1 minute') s
  WHERE (_time_from IS NULL OR s::time >= _time_from) AND (_time_to IS NULL OR s::time <= _time_to)
  AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.tarotist_id = _tarotist_id AND b.status <> 'cancelled'
    AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)')
      && tsrange(s,s+interval '30 minutes','[)'));
$$;

-- Row locks and DISTINCT recipients make automated reminders idempotent.
CREATE OR REPLACE FUNCTION public.set_booking_payment_status(_booking_id uuid, _status text, _refund_amount integer DEFAULT NULL::integer, _note text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, payment_status text, refund_amount integer, refunded_at timestamp with time zone, paid_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE existing public.bookings;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION '관리자만 결제 상태를 변경할 수 있습니다';
  END IF;

  SELECT * INTO existing FROM public.bookings x WHERE x.id = _booking_id FOR UPDATE;
  IF existing.id IS NULL THEN RAISE EXCEPTION '예약을 찾을 수 없습니다'; END IF;
  IF _status = 'paid' AND existing.status = 'cancelled' THEN RAISE EXCEPTION '취소된 예약은 결제 완료로 변경할 수 없습니다'; END IF;
  IF _refund_amount IS NOT NULL AND (_refund_amount < 0 OR _refund_amount > existing.price) THEN RAISE EXCEPTION '유효하지 않은 환불 금액입니다'; END IF;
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
CREATE OR REPLACE FUNCTION public.notify_overdue_unpaid_bookings()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  t_name text;
  notified_count integer := 0;
  warn_window interval := interval '6 hours';
BEGIN
  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND b.payment_due_at IS NOT NULL
      AND b.payment_due_at > now()
      AND b.payment_due_at <= now() + warn_window
      AND b.due_soon_notified_at IS NULL
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_due_soon', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id,
           '입금 기한 임박 예약',
           format('%s %s · %s · %s명 · %s원 — 입금 기한 %s (약 %s시간 남음)',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999'),
                  to_char(r.payment_due_at, 'MM-DD HH24:MI'),
                  greatest(0, round(extract(epoch from (r.payment_due_at - now())) / 3600.0))),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '입금 기한이 곧 마감됩니다',
            format('%s %s 예약(%s원)의 입금 기한은 %s까지입니다. 기한 내 입금하지 않으면 예약이 취소될 수 있어요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999'),
                   to_char(r.payment_due_at, 'MM-DD HH24:MI')),
            'booking_due_soon',
            r.id);

    UPDATE public.bookings SET due_soon_notified_at = now() WHERE id = r.id;
    notified_count := notified_count + 1;
  END LOOP;

  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND b.payment_due_at IS NOT NULL
      AND b.payment_due_at < now()
      AND b.overdue_notified_at IS NULL
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_overdue', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id,
           '입금 기한 경과 예약',
           format('%s %s · %s · %s명 · %s원 — 입금 기한(%s)이 지났습니다.',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999'),
                  to_char(r.payment_due_at, 'MM-DD HH24:MI')),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '입금 기한이 지났습니다',
            format('%s %s 예약(%s원)의 입금 기한이 지났습니다. 입금 후 상담이 확정됩니다. 문의가 필요하면 연락 주세요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999')),
            'booking_overdue',
            r.id);

    UPDATE public.bookings SET overdue_notified_at = now() WHERE id = r.id;
    notified_count := notified_count + 1;
  END LOOP;

  RETURN notified_count;
END;
$function$;
CREATE OR REPLACE FUNCTION public.cancel_overdue_unpaid_bookings(_grace_hours integer DEFAULT 24)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  t_name text;
  cancelled_count integer := 0;
  grace interval := make_interval(hours => GREATEST(COALESCE(_grace_hours, 0), 0));
BEGIN
  FOR r IN
    SELECT b.id, b.user_id, b.tarotist_id, b.booking_date, b.booking_time,
           b.party_size, b.price, b.payment_due_at
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled'
      AND COALESCE(b.payment_due_at, b.created_at + interval '24 hours') + grace < now()
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT name INTO t_name FROM public.tarotists WHERE id = r.tarotist_id;

    UPDATE public.bookings
    SET status = 'cancelled',
        cancelled_at = now(),
        pending_reschedule_date = NULL, pending_reschedule_time = NULL,
        reschedule_requested_at = NULL, reschedule_status = NULL,
        auto_cancelled_at = now(),
        refund_policy_applied = COALESCE(refund_policy_applied, 'auto_cancel_unpaid')
    WHERE id = r.id;

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_auto_cancelled', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id,
           '미결제 예약 자동 취소',
           format('%s %s · %s · %s명 · %s원 — 입금 기한 경과로 자동 취소되었습니다.',
                  r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                  coalesce(t_name, '상담사'), r.party_size,
                  to_char(r.price, 'FM999,999,999')),
           'ops_booking',
           r.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (r.user_id,
            '예약이 자동 취소되었습니다',
            format('%s %s 예약(%s원)이 입금 기한 경과로 자동 취소되었습니다. 다시 예약하시려면 예약 화면에서 새로 신청해 주세요.',
                   r.booking_date, to_char(r.booking_time, 'HH24:MI'),
                   to_char(r.price, 'FM999,999,999')),
            'booking_cancelled',
            r.id);

    cancelled_count := cancelled_count + 1;
  END LOOP;
  RETURN cancelled_count;
END;
$$;
CREATE OR REPLACE FUNCTION public.notify_booking_paid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _tarotist text;
  _body text;
  _contact text;
BEGIN
  IF NEW.payment_status = 'paid' AND (OLD.payment_status IS DISTINCT FROM 'paid') THEN
    SELECT name INTO _tarotist FROM public.tarotists WHERE id = NEW.tarotist_id;
    _contact := COALESCE(NEW.contact_phone, (SELECT phone FROM public.profiles WHERE user_id = NEW.user_id));

    _body := to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
      || ' · ' || COALESCE(_tarotist, '상담사') || ' · ' || NEW.party_size || '명 · '
      || NEW.duration_min || '분 · ' || NEW.price || '원';

    INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
    VALUES ('booking_paid', now());

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    SELECT DISTINCT ur.user_id, '결제 완료 상담 일정',
      _body || CASE WHEN _contact IS NOT NULL THEN ' · 연락처 ' || _contact ELSE '' END,
      'booking', NEW.id
    FROM public.user_roles ur
    WHERE ur.role IN ('admin', 'ops_viewer');

    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (NEW.user_id, '결제가 완료됐어요', _body, 'booking', NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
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

  -- Auto-cancel already inserts its own 'booking_cancelled' notification;
  -- skip the generic status-change notice to avoid duplicates.
  IF NEW.status::text = 'cancelled'
     AND NEW.auto_cancelled_at IS NOT NULL
     AND OLD.auto_cancelled_at IS NULL THEN
    RETURN NEW;
  END IF;

  -- The paid trigger already emits the detailed customer confirmation once.
  IF NEW.status = 'confirmed' AND NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN RETURN NEW; END IF;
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
    format('예약 상태가 ''%s''로 변경됐어요', label),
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
REVOKE ALL ON FUNCTION public.notify_overdue_unpaid_bookings(),public.cancel_overdue_unpaid_bookings(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.notify_overdue_unpaid_bookings(),public.cancel_overdue_unpaid_bookings(integer) TO service_role;
-- Public, non-identifying occupied starts for the requested consultation length.
CREATE OR REPLACE FUNCTION public.get_occupied_booking_starts(_tarotist_id uuid,_booking_date date,_duration_min integer DEFAULT 30)
RETURNS TABLE(booking_time time) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public,pg_temp AS $$
BEGIN
  IF _duration_min IS NULL OR _duration_min NOT BETWEEN 30 AND 240 OR _duration_min % 30 <> 0 THEN RAISE EXCEPTION 'Invalid duration'; END IF;
  RETURN QUERY SELECT s::time FROM generate_series(_booking_date::timestamp,
    _booking_date::timestamp + interval '23 hours 59 minutes',interval '1 minute') s
  WHERE EXISTS (SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_tarotist_id AND b.status<>'cancelled'
    AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)')
      && tsrange(s,s+_duration_min*interval '1 minute','[)'));
END $$;
REVOKE ALL ON FUNCTION public.get_occupied_booking_starts(uuid,date,integer) FROM PUBLIC,service_role;
GRANT EXECUTE ON FUNCTION public.get_occupied_booking_starts(uuid,date,integer) TO anon,authenticated;
-- Preserve the historical creation and unpaid-transition notices while sending
-- one copy to each operator even when the operator has multiple roles.
CREATE OR REPLACE FUNCTION public.notify_booking_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _due timestamptz;
  _pay record;
  _body text;
  _tname text;
  _admin_body text;
  _contact text;
BEGIN
  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_created', now());

  _due := COALESCE(NEW.payment_due_at, NEW.created_at + interval '24 hours');

  SELECT bank_name, account_number, account_holder
    INTO _pay
  FROM public.payment_settings
  WHERE is_active = true
  ORDER BY updated_at DESC
  LIMIT 1;

  SELECT name INTO _tname FROM public.tarotists WHERE id = NEW.tarotist_id;

  _contact := COALESCE(NEW.contact_phone, (SELECT phone FROM public.profiles WHERE user_id = NEW.user_id));

  _body := to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
    || ' · ' || NEW.party_size || '명 · ' || NEW.price || '원';

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  VALUES (NEW.user_id, '예약이 접수됐어요', _body, 'booking', NEW.id);

  IF NEW.payment_status IS DISTINCT FROM 'paid'::payment_status THEN
    INSERT INTO public.notifications (user_id, title, body, type, booking_id)
    VALUES (
      NEW.user_id,
      '입금 안내',
      NEW.price || '원을 '
        || to_char(_due AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
        || '까지 입금해 주세요.'
        || CASE WHEN _pay.account_number IS NOT NULL
             THEN ' 입금 계좌: ' || _pay.bank_name || ' ' || _pay.account_number
                  || ' (예금주 ' || _pay.account_holder || ')'
             ELSE '' END
        || CASE WHEN _contact IS NOT NULL
             THEN ' 안내 연락처: ' || _contact || '.'
             ELSE ' 연락처가 등록되지 않았어요. 마이페이지에서 연락처를 저장해 주세요.' END
        || ' 기한이 지나면 예약이 자동으로 확정되지 않을 수 있어요.',
      'payment',
      NEW.id
    );
  END IF;

  _admin_body := COALESCE(_tname || ' · ', '') || _body
    || CASE WHEN _contact IS NOT NULL THEN ' · 연락처 ' || _contact ELSE '' END
    || CASE WHEN NEW.payment_status IS DISTINCT FROM 'paid'::payment_status
         THEN ' · 입금 기한 ' || to_char(_due AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI')
         ELSE '' END;

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  SELECT DISTINCT ur.user_id, '새 예약이 접수됐어요', _admin_body, 'ops_booking', NEW.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::app_role, 'ops_viewer'::app_role)
    AND ur.user_id IS DISTINCT FROM NEW.user_id;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_booking_pending_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _due timestamptz;
  _tname text;
  _body text;
BEGIN
  IF NEW.payment_status <> 'unpaid'::payment_status
     OR OLD.payment_status IS NOT DISTINCT FROM NEW.payment_status THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.ops_dashboard_events (event_type, occurred_at)
  VALUES ('booking_pending_payment', now());

  _due := COALESCE(NEW.payment_due_at, NEW.created_at + interval '24 hours');
  SELECT name INTO _tname FROM public.tarotists WHERE id = NEW.tarotist_id;

  _body := COALESCE(_tname || ' · ', '')
    || to_char(NEW.booking_date, 'YYYY-MM-DD') || ' ' || to_char(NEW.booking_time, 'HH24:MI')
    || ' · ' || NEW.party_size || '명 · ' || NEW.price || '원 · 입금 기한 '
    || to_char(_due AT TIME ZONE 'Asia/Seoul', 'MM-DD HH24:MI');

  INSERT INTO public.notifications (user_id, title, body, type, booking_id)
  SELECT DISTINCT ur.user_id, '입금 대기 예약이 있어요', _body, 'ops_booking', NEW.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::app_role, 'ops_viewer'::app_role);

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_booking_created(),public.notify_booking_pending_payment() FROM PUBLIC,anon,authenticated;
COMMIT;
