-- Transfer evidence is entered by an administrator after checking the bank.
-- No bank/API transfers occur here. Keep historical unverified receipts distinct.
BEGIN;
ALTER TABLE public.bookings ADD COLUMN deposit_reported_at timestamptz,
  ADD COLUMN deposit_flagged_at timestamptz,
  ADD COLUMN deposit_note text CHECK (char_length(deposit_note)<=500),
  DROP CONSTRAINT bookings_confirmation_basis_check,
  ADD CONSTRAINT bookings_confirmation_basis_check CHECK (confirmation_basis IN
    ('unverified_legacy','self_report','simulator_verified','provider_verified','bank_verified'));

CREATE TABLE private.cash_evidence (
  booking uuid NOT NULL REFERENCES public.bookings(id), kind text NOT NULL CHECK(kind IN ('receipt','payout')),
  action text NOT NULL CHECK(action IN ('verify','return','reconcile','payout')),
  bank_ref text UNIQUE NOT NULL CHECK(bank_ref ~ '^[A-Z0-9][A-Z0-9_-]{5,63}$'),
  amount integer NOT NULL CHECK(amount>0), actor uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(booking,kind)
);
-- Claim BEFORE making the external transfer. No auto-release after a network timeout.
CREATE TABLE private.cash_claims (
  booking uuid PRIMARY KEY REFERENCES public.bookings(id), actor uuid NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(), amount integer NOT NULL CHECK(amount>0)
);
CREATE TABLE private.cash_flags(
  booking uuid PRIMARY KEY REFERENCES public.bookings(id), actor uuid NOT NULL,
  flagged_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON private.cash_evidence, private.cash_claims, private.cash_flags FROM PUBLIC,anon,authenticated,service_role;
REVOKE EXECUTE ON FUNCTION public.set_booking_payment_status(uuid,text,integer,text)
  FROM PUBLIC,anon,authenticated,service_role;

-- Direct table edits, including those from an admin session, must not bypass review.
CREATE FUNCTION private.cash_client_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.deposit_reported_at IS NOT NULL AND
    (NEW.deposit_reported_at IS DISTINCT FROM OLD.deposit_reported_at OR
      (NEW.payment_environment,NEW.payment_route) IS DISTINCT FROM (OLD.payment_environment,OLD.payment_route) OR
    (OLD.paid_at IS NULL AND ROW(NEW.booking_date,NEW.booking_time,NEW.price,NEW.depositor_name,NEW.user_id,NEW.tarotist_id)
    IS DISTINCT FROM ROW(OLD.booking_date,OLD.booking_time,OLD.price,OLD.depositor_name,OLD.user_id,OLD.tarotist_id))) THEN
   RAISE EXCEPTION '입금 대조 중에는 예약과 입금자명을 변경할 수 없어요.';
 END IF;
 IF current_user NOT IN ('authenticated','anon','service_role') THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.deposit_reported_at IS NULL AND NEW.deposit_flagged_at IS NULL AND NEW.deposit_note IS NULL AND NEW.status='pending_payment'
     AND NEW.paid_at IS NULL AND NEW.payment_status='unpaid' AND NEW.refunded_at IS NULL AND NEW.refund_amount IS NULL
     THEN RETURN NEW; END IF;
 ELSIF ROW(NEW.deposit_note,NEW.deposit_reported_at,NEW.deposit_flagged_at,NEW.payment_status,NEW.paid_at,NEW.refunded_at,
    NEW.refund_amount,NEW.refund_policy_applied,NEW.confirmation_basis,NEW.cancelled_at,NEW.payment_due_at)
   IS NOT DISTINCT FROM ROW(OLD.deposit_note,OLD.deposit_reported_at,OLD.deposit_flagged_at,OLD.payment_status,OLD.paid_at,OLD.refunded_at,
    OLD.refund_amount,OLD.refund_policy_applied,OLD.confirmation_basis,OLD.cancelled_at,OLD.payment_due_at)
   AND (NEW.status=OLD.status OR (OLD.status='confirmed' AND NEW.status='completed')) THEN RETURN NEW;
 END IF;
 RAISE EXCEPTION '입금·환불 대조 화면을 이용해 주세요.' USING ERRCODE='42501';
END $$;
CREATE TRIGGER cash_client_guard BEFORE INSERT OR UPDATE ON public.bookings
 FOR EACH ROW EXECUTE FUNCTION private.cash_client_guard();

-- Final row guard also covers legacy definer functions and post-trigger changes.
CREATE FUNCTION private.cash_final_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.payment_environment<>'live' OR NEW.payment_route NOT IN ('self_report','legacy_unknown') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.paid_at IS NOT NULL AND
    (NEW.paid_at IS DISTINCT FROM OLD.paid_at OR NEW.price<>OLD.price OR NEW.user_id<>OLD.user_id OR
     NEW.tarotist_id<>OLD.tarotist_id OR (OLD.payment_status='refunded' AND
       ROW(NEW.payment_status,NEW.refund_amount,NEW.refunded_at) IS DISTINCT FROM
       ROW(OLD.payment_status,OLD.refund_amount,OLD.refunded_at))) THEN RAISE EXCEPTION 'CASH_LOCKED'; END IF;
 IF TG_OP='UPDATE' AND NEW.status='completed' AND OLD.status<>'completed'
   AND NEW.confirmation_basis<>'bank_verified' AND NEW.payment_route='self_report'
   AND NOT EXISTS(SELECT FROM private.consult_sessions WHERE booking_id=NEW.id AND started_at IS NOT NULL)
   THEN RAISE EXCEPTION 'RECEIPT_REQUIRED'; END IF;
 IF (TG_OP='INSERT' OR OLD.paid_at IS NULL) AND
   (NEW.paid_at IS NOT NULL OR NEW.status IN ('confirmed','completed') OR NEW.payment_status='paid') THEN
  IF NEW.confirmation_basis<>'bank_verified' OR NOT EXISTS(SELECT FROM private.cash_evidence e
      WHERE e.booking=NEW.id AND e.kind='receipt' AND e.amount=NEW.price AND e.recorded_at=NEW.paid_at)
    THEN RAISE EXCEPTION 'RECEIPT_REQUIRED'; END IF;
 END IF;
 IF NEW.payment_status='refunded' AND (TG_OP='INSERT' OR OLD.payment_status<>'refunded') AND
    NOT EXISTS(SELECT FROM private.cash_evidence e WHERE e.booking=NEW.id AND e.kind='payout'
       AND e.amount=NEW.refund_amount AND NEW.status='cancelled') THEN RAISE EXCEPTION 'PAYOUT_REQUIRED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cash_final_guard AFTER INSERT OR UPDATE ON public.bookings
 FOR EACH ROW EXECUTE FUNCTION private.cash_final_guard();
REVOKE ALL ON FUNCTION private.cash_client_guard(),private.cash_final_guard() FROM PUBLIC,anon,authenticated,service_role;

DROP FUNCTION public.report_booking_deposit(uuid,text,text);
CREATE FUNCTION public.report_booking_deposit(_booking_id uuid,_depositor_name text,_memo text DEFAULT NULL)
RETURNS TABLE(id uuid,status text,payment_status text,paid_at timestamptz,depositor_name text,
 already_reported boolean,deposit_reported_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.bookings; n text:=nullif(btrim(_depositor_name),''); duplicate boolean;
BEGIN
 SELECT * INTO b FROM public.bookings x WHERE x.id=_booking_id AND x.user_id=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '본인 예약만 입금 보고할 수 있습니다' USING ERRCODE='42501'; END IF;
 IF b.payment_environment<>'live' OR b.payment_route<>'self_report' OR EXISTS(
   SELECT FROM public.payment_sandbox_orders o WHERE o.booking_id=b.id) THEN RAISE EXCEPTION '입금 보고 대상이 아닙니다.'; END IF;
 IF b.status='cancelled' OR b.payment_status='refunded' THEN RAISE EXCEPTION '취소된 예약에는 입금 보고를 할 수 없습니다'; END IF;
 IF n IS NULL OR length(n)>30 OR length(coalesce(_memo,''))>500 THEN RAISE EXCEPTION '입금자명과 메모를 확인해 주세요.'; END IF;
 IF b.paid_at IS NOT NULL AND b.confirmation_basis<>'bank_verified' THEN
   RAISE EXCEPTION '이전 입금 내역을 확인 중입니다. 다시 송금하지 마세요.';
 END IF;
 duplicate:=b.deposit_reported_at IS NOT NULL OR b.paid_at IS NOT NULL;
 IF NOT duplicate THEN
  IF b.status<>'pending_payment' OR b.payment_status<>'unpaid' OR b.price<=0 THEN RAISE EXCEPTION '예약 상태를 확인해 주세요.'; END IF;
  IF clock_timestamp()>=least(b.payment_due_at,(b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul')
    THEN RAISE EXCEPTION '입금 기한이 지났어요. 이미 이체했다면 다시 보내지 말고 고객센터로 문의해 주세요.'; END IF;
  UPDATE public.bookings x SET depositor_name=n,deposit_note=nullif(btrim(_memo),''),
   deposit_reported_at=clock_timestamp(),confirmation_basis='self_report'
   WHERE x.id=b.id RETURNING x.* INTO b;
  INSERT INTO public.notifications(user_id,title,body,type,booking_id)
    SELECT DISTINCT ur.user_id,'입금 대조 요청', CASE WHEN b.is_instant THEN '실시간 상담 · ' ELSE '예약 상담 · ' END
     ||b.price||'원 · 관리자 홈에서 실제 수취 내역을 대조해 주세요.','ops_booking',b.id
     FROM public.user_roles ur WHERE ur.role='admin';
 END IF;
 RETURN QUERY SELECT b.id,b.status::text,b.payment_status::text,b.paid_at,b.depositor_name,duplicate,b.deposit_reported_at;
END $$;

CREATE FUNCTION private.approve_time_refund(_booking uuid,_amount integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.bookings;
BEGIN
 IF auth.uid() IS NULL OR private.has_role(auth.uid(),'admin') IS NOT TRUE THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 SELECT * INTO b FROM public.bookings WHERE id=_booking FOR UPDATE;
 IF NOT FOUND OR b.status NOT IN ('confirmed','completed') OR b.price IS DISTINCT FROM _amount OR
  _amount<=0 OR b.payment_environment<>'live' OR b.payment_route<>'self_report' OR b.paid_at IS NULL OR
  b.payment_status<>'paid' OR b.refunded_at IS NOT NULL OR coalesce(b.refund_amount,0)<>0 THEN RAISE EXCEPTION 'CHANGED'; END IF;
 PERFORM private.consult_notify(b.user_id,'cancel:'||b.id,'/mypage','상담 시간 보호 · 환불 승인',
   '전액 환불을 승인했어요. 실제 송금이 끝나면 다시 알려드려요.');
 UPDATE public.bookings SET status='cancelled',cancelled_at=clock_timestamp(),refund_amount=price,
  refund_policy_applied='full',cancel_reason='상담 시간 보호',pending_reschedule_date=NULL,
  pending_reschedule_time=NULL,reschedule_requested_at=NULL,reschedule_status=NULL WHERE id=b.id;
END $$;
REVOKE ALL ON FUNCTION private.approve_time_refund(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.review_cash_booking(_actor uuid,_booking uuid,_action text,_amount integer,
 _reference text,_acknowledge boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.bookings; t private.cash_evidence; owner_id uuid; miss uuid;
 target text; key text:=upper(btrim(coalesce(_reference,''))); at_time timestamptz;
 slot timestamptz; duplicate boolean:=false;
BEGIN
 IF auth.uid() IS NULL OR _actor IS DISTINCT FROM auth.uid() OR private.has_role(_actor,'admin') IS NOT TRUE
  THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 IF _acknowledge IS NOT TRUE OR _action IS NULL OR _action NOT IN ('verify','return','flag','claim','payout','reconcile')
   OR coalesce(_amount,0)<=0 THEN RAISE EXCEPTION 'CHECK_EVIDENCE'; END IF;
 -- Use the same lock order as instant expiry/refund decisions.
 SELECT id INTO miss FROM private.instant_requests WHERE booking=_booking FOR UPDATE;
 SELECT * INTO b FROM public.bookings WHERE id=_booking FOR UPDATE;
 IF NOT FOUND OR b.payment_environment<>'live' OR b.payment_route<>'self_report' OR
   b.price<>_amount OR EXISTS(SELECT FROM public.payment_sandbox_orders WHERE booking_id=b.id)
   THEN RAISE EXCEPTION 'AMOUNT_CHANGED'; END IF;
 slot:=(b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul';
 IF _action='flag' THEN
  IF b.deposit_reported_at IS NULL OR b.paid_at IS NOT NULL THEN RAISE EXCEPTION 'CHANGED'; END IF;
  INSERT INTO private.cash_flags(booking,actor) VALUES (b.id,_actor) ON CONFLICT DO NOTHING;
  IF FOUND THEN
   UPDATE public.bookings SET deposit_flagged_at=clock_timestamp() WHERE id=b.id;
   PERFORM private.consult_notify(b.user_id,'cash-flag:'||b.id,'/mypage','입금 내역 확인 필요',
     '금액 또는 입금자명 확인이 필요해요. 다시 송금하지 말고 고객센터에 문의해 주세요.');
  ELSE duplicate:=true; END IF;
 ELSIF _action='claim' THEN
  IF b.status<>'cancelled' OR b.payment_status<>'paid' OR b.refunded_at IS NOT NULL OR
     b.refund_amount IS DISTINCT FROM _amount OR NOT EXISTS(SELECT FROM private.cash_evidence
       WHERE booking=b.id AND kind='receipt' AND amount=_amount) THEN RAISE EXCEPTION 'CHANGED'; END IF;
  INSERT INTO private.cash_claims(booking,actor,amount) VALUES(b.id,_actor,_amount) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'ALREADY_CLAIMED'; END IF;
 ELSE
  IF key !~ '^[A-Z0-9][A-Z0-9_-]{5,63}$' THEN RAISE EXCEPTION 'CHECK_EVIDENCE'; END IF;
  target:=CASE WHEN _action='payout' THEN 'payout' ELSE 'receipt' END;
  SELECT * INTO t FROM private.cash_evidence WHERE booking=b.id AND kind=target;
  IF FOUND THEN
   IF t.action<>_action OR t.bank_ref<>key OR t.actor<>_actor OR t.amount<>_amount THEN RAISE EXCEPTION 'CHANGED'; END IF;
   duplicate:=true;
  ELSE
   IF _action='payout' THEN
    SELECT c.actor INTO owner_id FROM private.cash_claims c WHERE c.booking=b.id AND c.amount=_amount;
    IF owner_id IS DISTINCT FROM _actor OR b.status<>'cancelled' OR b.payment_status<>'paid'
      OR b.refund_amount IS DISTINCT FROM _amount OR b.refunded_at IS NOT NULL THEN RAISE EXCEPTION 'CLAIM_REQUIRED'; END IF;
   ELSIF _action='reconcile' THEN
    IF b.payment_status<>'paid' OR b.paid_at IS NULL OR b.refunded_at IS NOT NULL OR
       b.confirmation_basis='bank_verified' THEN RAISE EXCEPTION 'CHANGED'; END IF;
   ELSE
    IF b.paid_at IS NOT NULL OR b.payment_status<>'unpaid' OR b.status NOT IN ('pending_payment','cancelled')
       THEN RAISE EXCEPTION 'CHANGED'; END IF;
    IF _action='verify' AND (b.status<>'pending_payment' OR b.deposit_reported_at IS NULL OR clock_timestamp()>=slot)
       THEN RAISE EXCEPTION 'SLOT_EXPIRED'; END IF;
    IF _action='return' AND b.status<>'cancelled' AND clock_timestamp()<slot THEN RAISE EXCEPTION 'CHANGED'; END IF;
   END IF;
   INSERT INTO private.cash_evidence(booking,kind,amount,actor,bank_ref,action)
      VALUES(b.id,target,_amount,_actor,key,_action) ON CONFLICT DO NOTHING RETURNING recorded_at INTO at_time;
   IF NOT FOUND THEN RAISE EXCEPTION 'DUPLICATE_REFERENCE'; END IF;
   IF _action='payout' THEN
    IF EXISTS(SELECT FROM private.consult_miss_reviews WHERE request_id=miss AND action='approve_refund') THEN
     PERFORM public.consult_misses(_actor,'record_refund',miss,'거래 내역 대조 후 송금 확인',_amount,
        _booking=>b.id,_acknowledge=>true);
    ELSE
     UPDATE public.bookings SET payment_status='refunded',refunded_at=at_time WHERE id=b.id;
     PERFORM private.consult_notify(b.user_id,'cash-paid-back:'||b.id,'/mypage','환불 송금 완료',
       '운영자가 '||_amount||'원 송금을 확인했어요. 계좌 입금 내역을 확인해 주세요.');
    END IF;
   ELSIF _action='reconcile' THEN
    UPDATE public.bookings SET confirmation_basis='bank_verified' WHERE id=b.id;
   ELSIF _action='return' THEN
    PERFORM private.consult_notify(b.user_id,'cancel:'||b.id,'/mypage','상담료 반환 예정',
      '취소되거나 시간이 지난 예약의 입금을 확인했어요. 전액 송금 대기 중입니다.');
    UPDATE public.bookings SET status='cancelled',cancelled_at=coalesce(cancelled_at,at_time),
     paid_at=at_time,payment_status='paid',confirmation_basis='bank_verified',
     refund_amount=price,refund_policy_applied='full',deposit_flagged_at=NULL WHERE id=b.id;
   ELSE
    UPDATE public.bookings SET confirmation_basis='bank_verified',deposit_flagged_at=NULL,
      paid_at=at_time,payment_status='paid',status='confirmed' WHERE id=b.id;
   END IF;
  END IF;
 END IF;
 RETURN jsonb_build_object('bookingId',b.id,'action',_action,'duplicate',duplicate,'actorId',_actor);
END $$;

CREATE FUNCTION public.cash_review_queue(_actor uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 IF auth.uid() IS NULL OR _actor IS DISTINCT FROM auth.uid() OR private.has_role(_actor,'admin') IS NOT TRUE
  THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 WITH q AS (
  SELECT b.*,t.name AS teacher,c.actor AS handler,c.claimed_at,rc.bank_ref AS receipt,po.bank_ref AS payout,
   (b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul' AS slot
  FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id
  LEFT JOIN private.cash_claims c ON c.booking=b.id
  LEFT JOIN private.cash_evidence rc ON rc.booking=b.id AND rc.kind='receipt'
  LEFT JOIN private.cash_evidence po ON po.booking=b.id AND po.kind='payout'
  WHERE b.payment_route='self_report' AND b.payment_environment='live' AND b.price>0 AND
   ((b.deposit_reported_at IS NOT NULL AND b.paid_at IS NULL)
    OR (b.payment_status='paid' AND b.status='cancelled' AND b.refund_amount=b.price)
    OR (b.payment_status='paid' AND b.status IN ('confirmed','completed') AND rc.booking IS NULL)
    OR po.recorded_at>statement_timestamp()-interval '7 days')
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',q.id,'teacher',q.teacher,'depositor',q.depositor_name,
   'note',q.deposit_note,'instant',q.is_instant,'reportedAt',q.deposit_reported_at,'price',q.price,'flagged',q.deposit_flagged_at IS NOT NULL,
   'slot',q.slot,'claimedAt',q.claimed_at,'mine',coalesce(q.handler=_actor,false),
   'receiptHint',right(q.receipt,4),'payoutHint',right(q.payout,4),'refundedAt',q.refunded_at,
   'step',CASE WHEN q.payout IS NOT NULL THEN 'done' WHEN q.paid_at IS NULL THEN
      CASE WHEN q.status='cancelled' OR q.slot<=statement_timestamp() THEN 'return' ELSE 'verify' END
     WHEN q.receipt IS NULL THEN 'reconcile' WHEN q.handler IS NULL THEN 'claim' ELSE 'payout' END)
   ORDER BY (q.payout IS NOT NULL), q.slot, q.id),'[]') INTO items FROM q;
 RETURN jsonb_build_object('items',items,'actorId',_actor);
END $$;
REVOKE ALL ON FUNCTION public.review_cash_booking(uuid,uuid,text,integer,text,boolean),
 public.cash_review_queue(uuid), public.report_booking_deposit(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_cash_booking(uuid,uuid,text,integer,text,boolean),
 public.cash_review_queue(uuid), public.report_booking_deposit(uuid,text,text) TO authenticated;

-- Preserve existing schedules, access checks, sandbox behavior and consultation protocol.
-- A timely transfer report suspends unpaid reminders and expiry while under review.
CREATE OR REPLACE FUNCTION public.notify_booking_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE _tarotist text; _body text; _contact text;
BEGIN
 IF NEW.status<>'cancelled' AND NEW.payment_status='paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN
  IF NEW.payment_environment<>'live' THEN
   INSERT INTO public.notifications(user_id,title,body,type,booking_id)
   VALUES(NEW.user_id,'테스트 입금 반영','실제 결제가 아닌 테스트 예약의 결제 상태가 반영됐습니다.','payment_sandbox',NEW.id);
   RETURN NEW;
  END IF;
  SELECT name INTO _tarotist FROM public.tarotists WHERE id=NEW.tarotist_id;
  _contact:=coalesce(NEW.contact_phone,(SELECT phone FROM public.profiles WHERE user_id=NEW.user_id));
  _body:=to_char(NEW.booking_date,'YYYY-MM-DD')||' '||to_char(NEW.booking_time,'HH24:MI')||' · '||coalesce(_tarotist,'상담사')||' · '||NEW.party_size||'명 · '||NEW.duration_min||'분 · '||NEW.price||'원';
  INSERT INTO public.ops_dashboard_events(event_type,occurred_at) VALUES('booking_paid',now());
  INSERT INTO public.notifications(user_id,title,body,type,booking_id)
  SELECT DISTINCT ur.user_id,'결제 완료 상담 일정',_body||CASE WHEN _contact IS NOT NULL THEN ' · 연락처 '||_contact ELSE '' END,'booking',NEW.id FROM public.user_roles ur WHERE ur.role IN ('admin','ops_viewer');
  INSERT INTO public.notifications(user_id,title,body,type,booking_id) VALUES(NEW.user_id,'결제가 완료됐어요',_body,'booking',NEW.id);
 END IF; RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION private.consult_sweep(_c uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rec record; point timestamptz:=clock_timestamp();
BEGIN
 UPDATE private.instant_requests SET state='expired'
 WHERE state='queued' AND expires_at<=point AND (_c IS NULL OR counselor=_c);
 FOR rec IN SELECT b.id FROM private.instant_requests r JOIN public.bookings b ON r.booking=b.id
   WHERE b.status='pending_payment' AND b.payment_status='unpaid' AND b.paid_at IS NULL
   AND ((b.deposit_reported_at IS NULL AND b.payment_due_at<=point)
      OR (b.deposit_reported_at IS NOT NULL AND ((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul')<=point)) AND (_c IS NULL OR r.counselor=_c)
   ORDER BY b.id FOR UPDATE OF b SKIP LOCKED LOOP
    UPDATE public.bookings SET status='cancelled',cancelled_at=point,auto_cancelled_at=point
      WHERE id=rec.id AND status='pending_payment' AND paid_at IS NULL;
 END LOOP;
 FOR rec IN SELECT b.id FROM private.consult_sessions s JOIN public.bookings b ON b.id=s.booking_id
   JOIN public.tarotists t ON t.id=s.counselor AND t.user_id=s.teacher
   WHERE s.started_at IS NOT NULL AND s.finished_at IS NULL AND s.ends_at<=point AND (_c IS NULL OR s.counselor=_c)
    AND b.status='confirmed' AND b.payment_status='paid' AND b.user_id=s.customer AND b.tarotist_id=s.counselor
   ORDER BY b.id FOR UPDATE OF b SKIP LOCKED LOOP
    UPDATE private.consult_sessions SET finished_at=ends_at WHERE booking_id=rec.id AND finished_at IS NULL;
    IF FOUND THEN UPDATE public.bookings SET status='completed' WHERE id=rec.id; END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.consult_booking_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   NEW.is_instant:=EXISTS(SELECT 1 FROM private.instant_requests r WHERE r.booking=NEW.id AND r.customer=NEW.user_id
    AND r.counselor=NEW.tarotist_id AND r.owner_id=auth.uid() AND r.state='accepted');
   RETURN NEW;
 END IF;
 IF OLD.is_instant IS DISTINCT FROM NEW.is_instant THEN RAISE EXCEPTION 'Booking mode is immutable'; END IF;
 IF OLD.is_instant THEN
  IF ROW(NEW.booking_date,NEW.booking_time,NEW.tarotist_id,NEW.user_id,NEW.duration_min,NEW.party_size,NEW.price,
        NEW.payment_due_at,NEW.payment_environment,NEW.payment_route,NEW.pending_reschedule_date,NEW.pending_reschedule_time)
    IS DISTINCT FROM ROW(OLD.booking_date,OLD.booking_time,OLD.tarotist_id,OLD.user_id,OLD.duration_min,OLD.party_size,OLD.price,
        OLD.payment_due_at,OLD.payment_environment,OLD.payment_route,OLD.pending_reschedule_date,OLD.pending_reschedule_time)
    OR (OLD.status='cancelled' AND NEW.status<>'cancelled') THEN RAISE EXCEPTION '실시간 상담은 일정을 변경할 수 없어요.'; END IF;
  IF OLD.paid_at IS NULL AND (NEW.paid_at IS NOT NULL OR NEW.status='confirmed') AND clock_timestamp()>=OLD.payment_due_at
    AND NEW.status<>'cancelled' AND OLD.deposit_reported_at IS NULL THEN
   RAISE EXCEPTION '입금 보고 기한이 지났어요. 이미 입금했다면 고객센터로 문의해 주세요.';
  END IF;
 END IF;
 IF ROW(OLD.booking_date,OLD.booking_time,OLD.duration_min,OLD.user_id,OLD.tarotist_id)
    IS DISTINCT FROM ROW(NEW.booking_date,NEW.booking_time,NEW.duration_min,NEW.user_id,NEW.tarotist_id)
    AND EXISTS(SELECT 1 FROM private.consult_sessions s WHERE s.booking_id=OLD.id AND (s.guest_joined OR s.teacher_joined))
    THEN RAISE EXCEPTION '입장한 상담은 일정을 변경할 수 없어요.'; END IF;
 RETURN NEW;
END $$;

-- New holds reserve a full five minutes for reconciliation after the five-minute report
-- window. Existing holds keep their original deadlines. Keep all three slot checks aligned.

CREATE OR REPLACE FUNCTION private.instant_free(_c uuid, _at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH times AS (SELECT _at AT TIME ZONE 'Asia/Seoul' a,
   date_trunc('minute',_at AT TIME ZONE 'Asia/Seoul')+interval '41 minutes' z)
 SELECT
 NOT EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_c AND b.status<>'cancelled'
   AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)') && tsrange(a,z,'[)'))
 AND NOT EXISTS(SELECT 1 FROM private.chat_trial_calendar c
   WHERE c.counselor_id=_c AND c.is_trial AND c.active
     AND tsrange(c.starts_at,c.starts_at+c.duration*interval '1 minute','[)') && tsrange(a,z,'[)'))
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_c AND e.is_active
   AND e.schedule_date BETWEEN a::date AND (z-interval '1 microsecond')::date AND (e.kind='closed' OR (e.kind='blocked' AND
     tsrange(e.schedule_date+e.start_time,e.schedule_date+e.end_time,'[)') && tsrange(a,z,'[)'))))
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_c AND e.is_active
    AND e.kind='override' AND e.schedule_date BETWEEN a::date AND (z-interval '1 microsecond')::date
    AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e2 WHERE e2.tarotist_id=_c AND e2.is_active
     AND e2.kind='override' AND e2.schedule_date=e.schedule_date
     AND e2.schedule_date+e2.start_time<=greatest(a,e.schedule_date::timestamp)
     AND e2.schedule_date+e2.end_time>=least(z,e.schedule_date+interval '1 day')))
 AND NOT EXISTS(SELECT 1 FROM private.counselor_alert_events v WHERE v.counselor_id=_c AND v.kind='return'
   AND v.published AND tstzrange(v.starts_at,v.ends_at,'[)') && tstzrange(_at,z AT TIME ZONE 'Asia/Seoul','[)'))
 AND NOT EXISTS(SELECT 1 FROM private.counselor_booking_options o WHERE o.counselor_id=_c AND (NOT o.published OR NOT (1=ANY(o.party_sizes))))
 FROM times
$$;
REVOKE ALL ON FUNCTION private.instant_free(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.enforce_booking_slot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE d date:=NEW.booking_date; t time:=NEW.booking_time; pending_changed boolean:=false;
BEGIN
 IF NEW.status='cancelled' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   pending_changed:=NEW.reschedule_status='pending' AND
     ROW(NEW.pending_reschedule_date,NEW.pending_reschedule_time,NEW.reschedule_status)
     IS DISTINCT FROM ROW(OLD.pending_reschedule_date,OLD.pending_reschedule_time,OLD.reschedule_status);
   IF NOT pending_changed AND ROW(NEW.tarotist_id,NEW.booking_date,NEW.booking_time,NEW.duration_min)
     IS NOT DISTINCT FROM ROW(OLD.tarotist_id,OLD.booking_date,OLD.booking_time,OLD.duration_min)
     AND OLD.status<>'cancelled' THEN RETURN NEW; END IF;
 END IF;
 PERFORM private.lock_tarotist_booking_policy(NEW.tarotist_id);
 IF TG_OP='INSERT' AND EXISTS(SELECT 1 FROM public.tarotist_customer_blocks b
   WHERE b.tarotist_id=NEW.tarotist_id AND b.customer_id=NEW.user_id AND b.is_active) THEN
   RAISE EXCEPTION '이 상담사에게 신규 예약을 할 수 없습니다. 문의 경로를 확인해주세요.' USING ERRCODE='42501';
 END IF;
 IF pending_changed THEN d:=NEW.pending_reschedule_date; t:=NEW.pending_reschedule_time; END IF;
 IF d IS NULL OR t IS NULL OR NEW.duration_min NOT BETWEEN 30 AND 240 OR NEW.duration_min%30<>0 THEN
   RAISE EXCEPTION 'Invalid booking date, time or duration'; END IF;
 IF d+t<=now() AT TIME ZONE 'Asia/Seoul' THEN RAISE EXCEPTION 'Cannot book a slot in the past'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tarotists x WHERE x.id=NEW.tarotist_id AND x.is_active) THEN
   RAISE EXCEPTION 'This tarotist is not available'; END IF;
 IF NOT (TG_OP='INSERT' AND EXISTS(
   SELECT 1 FROM private.instant_requests r WHERE r.booking=NEW.id AND r.customer=NEW.user_id
   AND r.owner_id=auth.uid() AND r.counselor=NEW.tarotist_id AND r.state='accepted'
   AND NEW.duration_min=30 AND NEW.party_size=1 AND NEW.status='pending_payment'
   AND d+t=date_trunc('minute',r.accepted_at AT TIME ZONE 'Asia/Seoul')+interval '11 minutes'
 )) AND NOT private.booking_window_is_open(NEW.tarotist_id,d,t,NEW.duration_min) THEN
   RAISE EXCEPTION 'Selected time is outside active availability'; END IF;
 IF EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=NEW.tarotist_id AND b.id<>NEW.id AND b.status<>'cancelled'
   AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)')
    &&tsrange(d+t,d+t+NEW.duration_min*interval '1 minute','[)')) THEN
   RAISE EXCEPTION 'Selected time slot is no longer available'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION private.instant_consult_base(_actor uuid,_action text,_counselor uuid DEFAULT NULL,
 _request uuid DEFAULT NULL,_lease uuid DEFAULT NULL,_price integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid:=auth.uid(); t public.tarotists; r private.instant_requests; d private.instant_desks;
 point timestamptz:=clock_timestamp(); slot timestamp; bid uuid; opt uuid; offer jsonb; items jsonb; tel text;
 manage boolean:=_action IN ('desk','open','close','pulse','accept','decline');
BEGIN
 IF a IS NULL OR a IS DISTINCT FROM _actor OR _action IS NULL OR _action NOT IN
  ('list','request','withdraw','desk','open','close','pulse','accept','decline') THEN
  RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 IF _action<>'list' THEN
  IF _action IN ('request','withdraw') THEN PERFORM pg_advisory_xact_lock(hashtextextended('instant:'||a,0)); END IF;
  PERFORM private.lock_tarotist_booking_policy(_counselor);
  SELECT * INTO t FROM public.tarotists WHERE id=_counselor FOR SHARE;
  IF t.id IS NULL OR (manage AND (t.user_id IS DISTINCT FROM a OR NOT t.is_active)) THEN
    RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
  SELECT * INTO d FROM private.instant_desks WHERE counselor=t.id;
  point:=clock_timestamp();
 END IF;
 PERFORM private.consult_sweep(CASE WHEN _action='list' THEN NULL ELSE _counselor END);
 IF _action='open' THEN
   IF _lease IS NULL OR t.price_30min<=0 OR EXISTS(SELECT 1 FROM private.counselor_booking_options o
    WHERE o.counselor_id=t.id AND (NOT o.published OR NOT 1=ANY(o.party_sizes))) THEN RAISE EXCEPTION 'OFFER'; END IF;
   INSERT INTO private.instant_desks VALUES(t.id,a,true,point+interval '90 seconds',_lease)
    ON CONFLICT(counselor) DO UPDATE SET owner_id=a,enabled=true,alive_until=EXCLUDED.alive_until,lease=_lease;
 ELSIF _action='close' THEN
   UPDATE private.instant_desks SET enabled=false,alive_until=point WHERE counselor=t.id AND owner_id=a;
   WITH closed AS (UPDATE private.instant_requests SET state='declined' WHERE counselor=t.id AND owner_id=a AND state='queued'
       RETURNING customer,id)
   INSERT INTO public.notifications(user_id,title,body,type,event_key,destination)
     SELECT customer,'실시간 접수 종료','다른 선생님이나 예약 상담을 확인해 주세요.','consult','decline:'||id,'/instant' FROM closed;
 ELSIF _action='pulse' THEN
   UPDATE private.instant_desks SET alive_until=point+interval '90 seconds'
    WHERE counselor=t.id AND owner_id=a AND lease=_lease AND enabled AND alive_until>point;
 ELSIF _action='request' THEN
   IF _request IS NULL OR t.user_id IS NULL OR t.user_id=a OR NOT t.is_active THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
   SELECT * INTO r FROM private.instant_requests WHERE id=_request;
   IF FOUND THEN
    IF (r.customer,r.counselor,r.quoted) IS DISTINCT FROM (a,t.id,_price) THEN RAISE EXCEPTION 'REQUEST'; END IF;
   ELSE
    IF t.price_30min IS DISTINCT FROM _price OR _price<=0 THEN RAISE EXCEPTION 'PRICE'; END IF;
    IF d.owner_id IS DISTINCT FROM t.user_id OR NOT d.enabled OR d.alive_until<=point
      OR NOT private.instant_free(t.id,point) OR EXISTS(SELECT 1 FROM public.tarotist_customer_blocks
          WHERE tarotist_id=t.id AND customer_id=a AND is_active) THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
    SELECT phone INTO tel FROM public.profiles WHERE user_id=a;
    IF tel IS NULL OR btrim(tel)!~'^[0-9-]+$' OR length(replace(btrim(tel),'-','')) NOT BETWEEN 9 AND 11 THEN
      RAISE EXCEPTION 'CONTACT'; END IF;
    IF EXISTS(SELECT 1 FROM private.instant_requests x LEFT JOIN public.bookings b ON b.id=x.booking
     WHERE x.customer=a AND ((x.state='queued' AND x.expires_at>point)
       OR (b.status IN ('pending_payment','confirmed') AND
         (b.booking_date+b.booking_time+interval '30 min') AT TIME ZONE 'Asia/Seoul'>point))) THEN RAISE EXCEPTION 'DUPLICATE'; END IF;
    IF (SELECT count(*) FROM private.instant_requests WHERE customer=a AND created_at>point-interval '1 minute')>=5
      OR (SELECT count(*) FROM private.instant_requests WHERE counselor=t.id AND state='queued')>=20 THEN RAISE EXCEPTION 'LIMIT'; END IF;
    INSERT INTO private.instant_requests(id,customer,counselor,owner_id,state,quoted,expires_at)
       VALUES(_request,a,t.id,t.user_id,'queued',_price,point+interval '15 minutes');
    PERFORM private.consult_notify(t.user_id,'request:'||_request,'/counselor-dashboard','실시간 상담 요청','대시보드에서 요청을 확인해 주세요.');
   END IF;
 ELSIF _action IN ('withdraw','accept','decline') THEN
   SELECT * INTO r FROM private.instant_requests WHERE id=_request AND counselor=t.id FOR UPDATE;
   IF NOT FOUND OR (manage AND r.owner_id<>a) OR (NOT manage AND r.customer<>a) THEN
     RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
   IF _action='withdraw' AND r.state='accepted' THEN
     UPDATE public.bookings SET status='cancelled',cancelled_at=point
      WHERE id=r.booking AND user_id=a AND status='pending_payment' AND payment_status='unpaid' AND paid_at IS NULL AND deposit_reported_at IS NULL;
     IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=r.booking AND status='cancelled')
       THEN RAISE EXCEPTION 'CHANGED'; END IF;
   ELSIF r.state='queued' AND _action IN ('withdraw','decline') THEN
     UPDATE private.instant_requests SET state=CASE WHEN manage THEN 'declined' ELSE 'withdrawn' END WHERE id=r.id;
     PERFORM private.consult_notify(CASE WHEN manage THEN r.customer ELSE r.owner_id END,'closed:'||r.id,
      CASE WHEN manage THEN '/instant' ELSE '/counselor-dashboard' END,
      CASE WHEN manage THEN '실시간 상담 요청이 거절됐어요' ELSE '손님이 대기를 취소했어요' END,'다른 예약이나 대기 내역을 확인해 주세요.');
   ELSIF _action='accept' AND r.state='queued' THEN
     IF r.quoted<>t.price_30min THEN RAISE EXCEPTION 'PRICE'; END IF;
     IF NOT EXISTS(SELECT 1 FROM private.instant_desks WHERE counselor=t.id AND owner_id=a AND enabled AND alive_until>point)
      OR NOT private.instant_free(t.id,point) OR r.expires_at<=point THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
     IF EXISTS(SELECT 1 FROM private.instant_requests x WHERE x.counselor=t.id AND x.owner_id=a AND x.state='queued'
       AND (x.created_at,x.id)<(r.created_at,r.id)) THEN RAISE EXCEPTION 'ORDER'; END IF;
     slot:=date_trunc('minute',point AT TIME ZONE 'Asia/Seoul')+interval '11 minutes';
     bid:=gen_random_uuid();
     SELECT option_id INTO opt FROM private.counselor_booking_options WHERE counselor_id=t.id;
     UPDATE private.instant_requests SET state='accepted',accepted_at=point,booking=bid WHERE id=r.id;
     INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,party_size,price,status,booking_option_id,payment_due_at)
       VALUES(bid,r.customer,t.id,slot::date,slot::time,30,1,r.quoted,'pending_payment',opt,point+interval '5 minutes');
     -- A person already waiting behind a 30-minute session must not time out
     -- during its hold. Keep the original place for 15 minutes after that hold.
     UPDATE private.instant_requests SET expires_at=greatest(expires_at,(slot AT TIME ZONE 'Asia/Seoul')+interval '45 minutes')
       WHERE counselor=t.id AND owner_id=a AND state='queued' AND expires_at>point;
     PERFORM private.consult_notify(r.customer,'accept:'||r.id,'/instant','실시간 상담 수락','5분 안에 입금하고 보고해 주세요. 운영자가 실제 입금을 확인하면 상담방이 열려요.');
   ELSIF NOT (_action='accept' AND r.state='accepted' OR _action='decline' AND r.state='declined'
      OR _action='withdraw' AND r.state='withdrawn') THEN RAISE EXCEPTION 'CHANGED'; END IF;
 END IF;
 -- Never send other customers' profiles, topics, names or ticket IDs to a customer.
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'price',s.price_30min,'online',s.online,
   'free',s.online AND private.instant_free(s.id,point),'waiting',s.waiting,'mine',s.mine) ORDER BY s.name,s.id),'[]'::jsonb)
 INTO offer FROM (
  SELECT t1.id,t1.name,t1.price_30min,coalesce(k.enabled AND k.alive_until>point,false) online,
    coalesce(k.lease=_lease,false) mine,
    (SELECT count(*) FROM private.instant_requests x WHERE x.state='queued' AND x.counselor=t1.id AND x.owner_id=t1.user_id AND x.expires_at>point) waiting
  FROM public.tarotists t1 LEFT JOIN private.instant_desks k ON k.counselor=t1.id AND k.owner_id=t1.user_id
  WHERE t1.is_active AND ((manage AND t1.id=_counselor AND t1.user_id=a) OR
   (NOT manage AND t1.user_id<>a AND k.enabled AND k.alive_until>point AND (_counselor IS NULL OR t1.id=_counselor)
     AND NOT EXISTS(SELECT 1 FROM public.tarotist_customer_blocks bl WHERE bl.customer_id=a AND bl.tarotist_id=t1.id AND bl.is_active)))
 ) s;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'bookingId',v.booking,'counselorId',v.counselor,'name',v.name,
  'label',v.label,'price',v.quoted,'state',v.effective,'position',v.pos,'deadline',v.deadline,'createdAt',v.created_at)
  ORDER BY v.priority,v.created_at,v.id),'[]'::jsonb) INTO items FROM (
   SELECT x.*,p1.name,CASE WHEN manage THEN coalesce(nullif(left(p.nickname,40),''),'손님') ELSE p1.name END label,
    CASE WHEN x.state='queued' AND x.expires_at<=point THEN 'expired'
         WHEN x.booking IS NOT NULL AND b.status='confirmed' AND ((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul')+interval '30 minutes'<=point THEN 'ended'
         ELSE coalesce(b.status::text,x.state) END effective,
    CASE WHEN x.state='queued' THEN (SELECT count(*) FROM private.instant_requests y WHERE y.counselor=x.counselor AND y.owner_id=x.owner_id
       AND y.state='queued' AND y.expires_at>point AND (y.created_at,y.id)<=(x.created_at,x.id)) ELSE 0 END pos,
    CASE WHEN x.booking IS NULL THEN x.expires_at WHEN b.status='pending_payment' THEN b.payment_due_at
       ELSE ((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul')+interval '30 minutes' END deadline,
    CASE WHEN b.status IN ('pending_payment','confirmed') AND b.booking_date+b.booking_time+interval '30 minutes'>point AT TIME ZONE 'Asia/Seoul' THEN 0
       WHEN x.state='queued' AND x.expires_at>point THEN 1 ELSE 2 END priority
   FROM private.instant_requests x JOIN public.tarotists p1 ON p1.id=x.counselor
    LEFT JOIN public.bookings b ON b.id=x.booking LEFT JOIN public.profiles p ON p.user_id=x.customer
   WHERE ((manage AND x.owner_id=a AND x.counselor=_counselor AND p1.user_id=a) OR (NOT manage AND x.customer=a))
     AND (x.created_at>point-interval '1 day' OR x.state='queued')
   ORDER BY priority,x.created_at DESC LIMIT 25
 ) v;
 RETURN jsonb_build_object('actorId',a,'serverTime',point,'offers',offer,'items',items);
END $$;

CREATE OR REPLACE FUNCTION public.instant_consult(_actor uuid,_action text,_counselor uuid DEFAULT NULL,
 _request uuid DEFAULT NULL,_lease uuid DEFAULT NULL,_price integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d private.customer_discipline_events; res jsonb; stop_until timestamptz;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM _actor THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 IF _action IN ('list','request','withdraw') THEN
   IF _action='request' THEN PERFORM pg_advisory_xact_lock(hashtextextended('instant:'||_actor,0)); END IF;
   SELECT * INTO d FROM private.customer_discipline_events WHERE customer=_actor ORDER BY revision DESC LIMIT 1;
   IF d.until_at>clock_timestamp() THEN
     stop_until:=d.until_at;
     IF _action='request' AND NOT EXISTS(SELECT 1 FROM private.instant_requests WHERE id=_request AND customer=_actor)
       THEN RAISE EXCEPTION 'CUSTOMER_SUSPENDED'; END IF;
   END IF;
 END IF;
 res:=private.instant_consult_staff(_actor,_action,_counselor,_request,_lease,_price);
 IF d.id IS NOT NULL THEN
   res:=res||jsonb_build_object('discipline',jsonb_build_object('activeUntil',stop_until,
     'latest',jsonb_build_object('action',d.action,'reason',d.reason,'createdAt',d.created_at,'until',d.until_at)));
 END IF;
 RETURN jsonb_set(res,'{items}',coalesce((
  SELECT jsonb_agg(x.item||jsonb_build_object(
    'verifyBy',(b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul',
    'reportedAt',coalesce(b.deposit_reported_at,b.paid_at),'flaggedAt',b.deposit_flagged_at)
    || CASE WHEN b.status='confirmed' AND b.payment_route='self_report' AND b.confirmation_basis<>'bank_verified'
       AND NOT EXISTS(SELECT FROM private.consult_sessions s WHERE s.booking_id=b.id AND s.started_at IS NOT NULL)
       THEN jsonb_build_object('state','pending_payment') ELSE '{}'::jsonb END
    ORDER BY x.position)
   FROM jsonb_array_elements(res->'items') WITH ORDINALITY x(item,position)
   LEFT JOIN public.bookings b ON b.id=(x.item->>'bookingId')::uuid
 ),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.consult_room(_actor uuid,_booking uuid,_action text,_body text DEFAULT NULL,
 _nonce uuid DEFAULT NULL,_after bigint DEFAULT 0,_seen bigint DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid:=auth.uid(); b public.bookings; t public.tarotists; s private.consult_sessions;
 guest boolean; point timestamptz; stage text; instant timestamptz; opens timestamptz; ending timestamptz;
 payload jsonb; previous text; changed boolean:=false; content text:=btrim(_body);
BEGIN
 IF a IS NULL OR _actor IS DISTINCT FROM a OR _action IS NULL OR _action NOT IN ('read','join','send','seen','finish')
   OR _after IS NULL OR _after<0 OR _seen IS NULL OR _seen<0 THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 SELECT bk.* INTO b FROM public.bookings bk JOIN public.tarotists tt ON tt.id=bk.tarotist_id
   WHERE bk.id=_booking AND a IN (bk.user_id,tt.user_id) AND bk.payment_environment='live' FOR UPDATE OF bk;
 IF NOT FOUND THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 SELECT * INTO t FROM public.tarotists WHERE id=b.tarotist_id;
 IF t.user_id IS NULL OR t.user_id=b.user_id OR a NOT IN (b.user_id,t.user_id) THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 guest:=a=b.user_id;
 point:=clock_timestamp();
 SELECT accepted_at INTO instant FROM private.instant_requests WHERE booking=b.id;
 IF instant IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.instant_requests WHERE booking=b.id
   AND customer=b.user_id AND owner_id=t.user_id AND counselor=t.id) THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 opens:=(b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul';
 ending:=opens+make_interval(mins=>b.duration_min);
 opens:=coalesce(instant,opens);
 SELECT * INTO s FROM private.consult_sessions WHERE booking_id=b.id FOR UPDATE;
 IF FOUND THEN
   IF (s.teacher,s.customer,s.counselor) IS DISTINCT FROM (t.user_id,b.user_id,b.tarotist_id) THEN
    RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
   ending:=s.ends_at;
 END IF;
 stage:=CASE WHEN b.status='cancelled' OR b.payment_status='refunded' OR (b.status='pending_payment' AND instant IS NOT NULL AND b.deposit_reported_at IS NULL AND point>=b.payment_due_at) THEN 'cancelled'
   WHEN b.status='completed' OR s.finished_at IS NOT NULL THEN 'ended'
   WHEN b.status<>'confirmed' OR b.payment_status<>'paid' OR b.paid_at IS NULL OR (b.payment_route='self_report' AND b.confirmation_basis<>'bank_verified' AND s.started_at IS NULL) THEN 'unpaid'
   WHEN point>=ending THEN 'ended' WHEN point<opens THEN 'upcoming' WHEN s.started_at IS NOT NULL THEN 'active' ELSE 'waiting' END;
 IF _action='join' AND stage='waiting' THEN
   IF s.booking_id IS NULL THEN
    INSERT INTO private.consult_sessions(booking_id,customer,teacher,counselor,ends_at)
      VALUES(b.id,b.user_id,t.user_id,b.tarotist_id,ending) RETURNING * INTO s;
   END IF;
   IF NOT (CASE WHEN guest THEN s.guest_joined ELSE s.teacher_joined END) THEN
    s.guest_joined:=s.guest_joined OR guest;
    s.teacher_joined:=s.teacher_joined OR NOT guest;
    IF s.guest_joined AND s.teacher_joined THEN
     s.started_at:=point;
     ending:=least(ending,point+make_interval(mins=>b.duration_min));
     stage:='active';
    END IF;
    UPDATE private.consult_sessions SET teacher_joined=s.teacher_joined,guest_joined=s.guest_joined,
      started_at=s.started_at,ends_at=ending WHERE booking_id=b.id RETURNING * INTO s;
    changed:=true;
    PERFORM private.consult_notify(CASE WHEN guest THEN s.teacher ELSE s.customer END,
     'joined:'||b.id||':'||a,'/consult-room/'||b.id,'상대방이 입장했어요','상담방에서 대화할 수 있어요.');
   END IF;
 ELSIF _action='finish' AND guest THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501';
 ELSIF _action='send' THEN
   IF _nonce IS NULL OR content IS NULL OR char_length(content) NOT BETWEEN 1 AND 2000 OR content !~ '[^[:space:]]'
    THEN RAISE EXCEPTION 'INVALID'; END IF;
   SELECT body INTO previous FROM private.consult_texts WHERE booking_id=b.id AND sender=a AND nonce=_nonce;
   IF FOUND THEN
    IF previous IS DISTINCT FROM content THEN RAISE EXCEPTION 'NONCE'; END IF;
   ELSIF stage='active' THEN
    IF (SELECT count(*) FROM private.consult_texts WHERE booking_id=b.id AND sender=a AND sent_at>point-interval '10 seconds')>=30
     THEN RAISE EXCEPTION 'LIMIT'; END IF;
    UPDATE private.consult_sessions SET last_seq=last_seq+1 WHERE booking_id=b.id RETURNING * INTO s;
    INSERT INTO private.consult_texts(booking_id,seq,sender,nonce,body) VALUES(b.id,s.last_seq,a,_nonce,content);
    changed:=true;
   ELSE RAISE EXCEPTION 'INACTIVE'; END IF;
 END IF;
 IF _seen>0 AND s.booking_id IS NOT NULL AND _seen<=s.last_seq AND
    _seen>(CASE WHEN guest THEN s.guest_seen ELSE s.teacher_seen END) THEN
   UPDATE private.consult_sessions SET guest_seen=CASE WHEN guest THEN _seen ELSE guest_seen END,
    teacher_seen=CASE WHEN NOT guest THEN _seen ELSE teacher_seen END WHERE booking_id=b.id RETURNING * INTO s;
   changed:=true;
 END IF;
 IF s.started_at IS NOT NULL AND s.finished_at IS NULL AND b.status='confirmed' AND b.payment_status='paid'
    AND (point>=ending OR (_action='finish' AND NOT guest AND stage='active')) THEN
   UPDATE private.consult_sessions SET finished_at=least(point,ending) WHERE booking_id=b.id;
   UPDATE public.bookings SET status='completed' WHERE id=b.id;
   PERFORM private.consult_notify(b.user_id,'finished:'||b.id,'/mypage','상담이 종료됐어요','내 예약에서 상담 기록을 확인해 주세요.');
   stage:='ended'; changed:=true;
 END IF;
 IF changed THEN
   INSERT INTO public.consult_signals(booking_id) VALUES(b.id)
    ON CONFLICT(booking_id) DO UPDATE SET revision=public.consult_signals.revision+1;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('seq',m.seq,'mine',m.sender=a,'body',m.body,
  'nonce',m.nonce,'sentAt',m.sent_at) ORDER BY m.seq),'[]'::jsonb) INTO payload
  FROM (SELECT * FROM private.consult_texts WHERE booking_id=b.id AND seq>_after ORDER BY seq LIMIT 80) m;
 RETURN jsonb_build_object('bookingId',b.id,'role',CASE WHEN guest THEN 'customer' ELSE 'teacher' END,
  'mode',CASE WHEN instant IS NOT NULL THEN 'instant' ELSE 'scheduled' END,'counselorName',t.name,
  'stage',stage,'serverTime',point,'opensAt',opens,'endsAt',ending,'messages',payload,
  'hasMore',coalesce(s.last_seq-_after>80,false),'joined',coalesce(CASE WHEN guest THEN s.guest_joined ELSE s.teacher_joined END,false),
  'peerJoined',coalesce(CASE WHEN guest THEN s.teacher_joined ELSE s.guest_joined END,false),
  'peerSeen',coalesce(CASE WHEN guest THEN s.teacher_seen ELSE s.guest_seen END,0));
END $$;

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
    WHERE b.payment_environment = 'live' AND b.payment_status = 'unpaid'
      AND b.status <> 'cancelled' AND b.deposit_reported_at IS NULL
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
    WHERE b.payment_environment = 'live' AND b.payment_status = 'unpaid'
      AND b.status <> 'cancelled' AND b.deposit_reported_at IS NULL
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
           b.party_size, b.price, b.payment_due_at, b.payment_environment
    FROM public.bookings b
    WHERE b.payment_status = 'unpaid'
      AND b.status <> 'cancelled' AND b.deposit_reported_at IS NULL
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

    IF r.payment_environment <> 'live' THEN
      INSERT INTO public.notifications(user_id,title,body,type,booking_id)
      VALUES(r.user_id,'테스트 예약 자동 취소','테스트 예약의 입금 기한이 지났습니다. 실제 환불이 실행된 것은 아닙니다.','payment_sandbox_booking',r.id);
      cancelled_count := cancelled_count + 1;
      CONTINUE;
    END IF;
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
COMMIT;
