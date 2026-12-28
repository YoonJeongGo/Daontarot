-- One booking and one ledger for both flows. No shared access to message bodies.
BEGIN;
ALTER TABLE public.bookings ADD COLUMN is_instant boolean NOT NULL DEFAULT false;
CREATE TABLE private.instant_desks(
 counselor uuid PRIMARY KEY REFERENCES public.tarotists(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES auth.users(id), enabled boolean NOT NULL,
 alive_until timestamptz NOT NULL, lease uuid NOT NULL
);
CREATE TABLE private.instant_requests(
 id uuid PRIMARY KEY, customer uuid NOT NULL REFERENCES auth.users(id),
 counselor uuid NOT NULL REFERENCES public.tarotists(id), owner_id uuid NOT NULL REFERENCES auth.users(id),
 state text NOT NULL CHECK(state IN ('queued','accepted','declined','withdrawn','expired')),
 quoted integer NOT NULL CHECK(quoted>0), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL, accepted_at timestamptz,
 booking uuid UNIQUE REFERENCES public.bookings(id) DEFERRABLE INITIALLY DEFERRED,
 CHECK(customer<>owner_id), CHECK((state='accepted')=(booking IS NOT NULL))
);
CREATE INDEX instant_fifo ON private.instant_requests(counselor,created_at,id) WHERE state='queued';
CREATE INDEX instant_customer ON private.instant_requests(customer,created_at DESC);
CREATE INDEX instant_deadlines ON private.instant_requests(expires_at) WHERE state='queued';
CREATE TABLE private.consult_sessions(
 booking_id uuid PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
 customer uuid NOT NULL, teacher uuid NOT NULL, counselor uuid NOT NULL,
 guest_joined boolean NOT NULL DEFAULT false, teacher_joined boolean NOT NULL DEFAULT false,
 started_at timestamptz, ends_at timestamptz NOT NULL, finished_at timestamptz,
 last_seq bigint NOT NULL DEFAULT 0, guest_seen bigint NOT NULL DEFAULT 0, teacher_seen bigint NOT NULL DEFAULT 0,
 CHECK(customer<>teacher), CHECK(guest_seen<=last_seq AND teacher_seen<=last_seq)
);
CREATE INDEX consult_deadlines ON private.consult_sessions(ends_at) WHERE finished_at IS NULL AND started_at IS NOT NULL;
CREATE TABLE private.consult_texts(
 booking_id uuid NOT NULL REFERENCES private.consult_sessions ON DELETE CASCADE,
 seq bigint NOT NULL, sender uuid NOT NULL, nonce uuid NOT NULL, body text NOT NULL,
 sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(booking_id,seq), UNIQUE(booking_id,sender,nonce),
 CHECK(char_length(body) BETWEEN 1 AND 2000 AND body ~ '[^[:space:]]')
);
CREATE INDEX consult_rate ON private.consult_texts(booking_id,sender,sent_at);
CREATE TABLE public.consult_signals(
 booking_id uuid PRIMARY KEY REFERENCES private.consult_sessions ON DELETE CASCADE,
 revision bigint NOT NULL DEFAULT 1
);
ALTER TABLE private.instant_desks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.instant_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.consult_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.consult_texts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consult_signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.instant_desks,private.instant_requests,private.consult_sessions,
 private.consult_texts,public.consult_signals FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.consult_member(_booking uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT 1 FROM private.consult_sessions s JOIN public.bookings b ON b.id=s.booking_id
 JOIN public.tarotists t ON t.id=b.tarotist_id WHERE s.booking_id=_booking AND t.user_id=s.teacher
 AND s.customer=b.user_id AND s.counselor=t.id AND auth.uid() IN (s.customer,s.teacher))
$$;
REVOKE ALL ON FUNCTION private.consult_member(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.consult_member(uuid) TO authenticated;
GRANT SELECT ON public.consult_signals TO authenticated;
CREATE POLICY members_only ON public.consult_signals FOR SELECT TO authenticated USING(private.consult_member(booking_id));
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime' AND NOT puballtables)
 THEN ALTER PUBLICATION supabase_realtime ADD TABLE public.consult_signals; END IF;
END $$;

ALTER TABLE public.notifications DROP CONSTRAINT notifications_internal_destination;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_internal_destination CHECK(destination IS NULL OR
 (event_key IS NOT NULL AND (destination IN('/counselor-apply','/counselor-profile','/counselor-dashboard','/instant','/mypage') OR
 destination ~ '^/(news|questions|community/post|counselor-events|trial-deals|consult-room)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')));

CREATE FUNCTION private.consult_notify(_who uuid,_key text,_path text,_title text,_body text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO public.notifications(user_id,title,body,type,event_key,destination)
 SELECT _who,_title,_body,'consult','consult:'||_key,_path WHERE _who IS NOT NULL
 ON CONFLICT(user_id,event_key) WHERE event_key IS NOT NULL DO NOTHING
$$;
REVOKE ALL ON FUNCTION private.consult_notify(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- A live desk is an explicit offer outside the weekly grid. Holidays, date
-- overrides, blocked periods, vacations and the complete 35-36 min hold still apply.
CREATE FUNCTION private.instant_free(_c uuid, _at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH times AS (SELECT _at AT TIME ZONE 'Asia/Seoul' a,
   date_trunc('minute',_at AT TIME ZONE 'Asia/Seoul')+interval '36 minutes' z)
 SELECT
 NOT EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=_c AND b.status<>'cancelled'
   AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)') && tsrange(a,z,'[)'))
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

-- Narrow exception: only the row being inserted by a counselor's atomic accept,
-- never a field supplied by an ordinary booking form. Keep other slot checks.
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
   AND d+t=date_trunc('minute',r.accepted_at AT TIME ZONE 'Asia/Seoul')+interval '6 minutes'
 )) AND NOT private.booking_window_is_open(NEW.tarotist_id,d,t,NEW.duration_min) THEN
   RAISE EXCEPTION 'Selected time is outside active availability'; END IF;
 IF EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=NEW.tarotist_id AND b.id<>NEW.id AND b.status<>'cancelled'
   AND tsrange(b.booking_date+b.booking_time,b.booking_date+b.booking_time+b.duration_min*interval '1 minute','[)')
    &&tsrange(d+t,d+t+NEW.duration_min*interval '1 minute','[)')) THEN
   RAISE EXCEPTION 'Selected time slot is no longer available'; END IF;
 RETURN NEW;
END $$;

-- An accepted hold cannot be moved, self-confirmed late or diverted to a test order.
CREATE FUNCTION private.consult_booking_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
  IF OLD.paid_at IS NULL AND (NEW.paid_at IS NOT NULL OR NEW.status='confirmed') AND clock_timestamp()>=OLD.payment_due_at THEN
   RAISE EXCEPTION '입금 보고 기한이 지났어요. 이미 입금했다면 고객센터로 문의해 주세요.';
  END IF;
 END IF;
 IF ROW(OLD.booking_date,OLD.booking_time,OLD.duration_min,OLD.user_id,OLD.tarotist_id)
    IS DISTINCT FROM ROW(NEW.booking_date,NEW.booking_time,NEW.duration_min,NEW.user_id,NEW.tarotist_id)
    AND EXISTS(SELECT 1 FROM private.consult_sessions s WHERE s.booking_id=OLD.id AND (s.guest_joined OR s.teacher_joined))
    THEN RAISE EXCEPTION '입장한 상담은 일정을 변경할 수 없어요.'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.consult_booking_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER consult_hold_guard BEFORE INSERT OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION private.consult_booking_guard();

-- Preserve the original elapsed-time rule for non-room completions. Only the private,
-- locked, previously joined session can attest an earlier real end or a timed close.
CREATE FUNCTION private.consult_ended(_id uuid,_customer uuid,_c uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.consult_sessions s JOIN public.tarotists t ON t.id=s.counselor
   WHERE s.booking_id=_id AND s.customer=_customer AND s.counselor=_c AND s.teacher=t.user_id
   AND s.started_at IS NOT NULL AND s.teacher_joined AND s.guest_joined AND s.finished_at IS NOT NULL
   AND s.finished_at<=clock_timestamp() AND (s.teacher=auth.uid() OR s.ends_at<=clock_timestamp()))
$$;
REVOKE ALL ON FUNCTION private.consult_ended(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.guard_consultation_completion() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE ending timestamptz; via_room boolean:=false;
BEGIN
 IF TG_OP='UPDATE' AND NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN RAISE EXCEPTION 'Completion time is server managed'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.completed_at IS NOT NULL THEN RAISE EXCEPTION 'Completion time is server managed'; END IF;
  IF NEW.status='completed' THEN RAISE EXCEPTION 'A new booking cannot already be completed'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.status='completed' AND OLD.status<>'completed' THEN
  IF OLD.status<>'confirmed' THEN RAISE EXCEPTION 'Only a confirmed consultation can complete'; END IF;
  IF current_user NOT IN ('authenticated','anon','service_role') THEN
    via_room:=private.consult_ended(OLD.id,OLD.user_id,OLD.tarotist_id);
  END IF;
  IF NOT via_room THEN
   IF auth.uid() IS NULL OR NOT (private.has_role(auth.uid(),'admin') OR private.owns_tarotist(OLD.tarotist_id,auth.uid())) THEN
    RAISE EXCEPTION 'Only the assigned counselor or administrator can complete a consultation'; END IF;
   ending:=(OLD.booking_date+OLD.booking_time+OLD.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul';
   IF ending>statement_timestamp() THEN RAISE EXCEPTION 'Consultation end time has not passed'; END IF;
  END IF;
  NEW.completed_at:=COALESCE(OLD.completed_at,statement_timestamp());
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION private.consult_booking_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; label text;
BEGIN
 SELECT user_id INTO recipient FROM public.tarotists WHERE id=NEW.tarotist_id;
 IF TG_OP='INSERT' OR ROW(NEW.status,NEW.booking_date,NEW.booking_time,NEW.reschedule_status)
    IS DISTINCT FROM ROW(OLD.status,OLD.booking_date,OLD.booking_time,OLD.reschedule_status) THEN
  label:=CASE WHEN NEW.status='cancelled' THEN '상담 취소' WHEN NEW.status='completed' THEN '상담 종료'
    WHEN NEW.reschedule_status='pending' THEN '시간 변경 요청' WHEN NEW.status='confirmed' THEN '상담 일정 확정' ELSE '예약 접수' END;
  PERFORM private.consult_notify(recipient,NEW.id::text||':'||gen_random_uuid()::text,'/counselor-dashboard',
    label,CASE WHEN NEW.is_instant THEN '실시간 상담 · 대시보드에서 확인하세요.'
      ELSE to_char(NEW.booking_date,'MM/DD')||' '||to_char(NEW.booking_time,'HH24:MI')||' · 대시보드에서 확인하세요.' END);
  IF TG_OP='UPDATE' THEN
   IF NEW.status='cancelled' AND OLD.status<>'cancelled' THEN
    PERFORM private.consult_notify(NEW.user_id,'cancel:'||NEW.id,CASE WHEN NEW.is_instant THEN '/instant' ELSE '/mypage' END,
     '상담 취소','신청 내역을 확인해 주세요. 이미 이체하셨다면 추가로 입금하지 말고 고객센터에 문의해 주세요.');
   ELSIF ROW(NEW.booking_date,NEW.booking_time,NEW.reschedule_status) IS DISTINCT FROM
     ROW(OLD.booking_date,OLD.booking_time,OLD.reschedule_status) THEN
    PERFORM private.consult_notify(NEW.user_id,NEW.id::text||':'||gen_random_uuid()::text,'/mypage',
     '상담 일정 변경 안내','마이페이지에서 변경 내역을 확인해 주세요.');
   END IF;
   UPDATE public.consult_signals SET revision=revision+1 WHERE booking_id=NEW.id;
   IF NEW.status='confirmed' AND OLD.status<>'confirmed' THEN
    PERFORM private.consult_notify(NEW.user_id,'room:'||NEW.id,'/consult-room/'||NEW.id,
     '상담방이 준비됐어요','입장 가능한 시간을 확인해 주세요.');
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.consult_booking_notice() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER consult_schedule_event AFTER INSERT OR UPDATE OF status,booking_date,booking_time,reschedule_status
 ON public.bookings FOR EACH ROW EXECUTE FUNCTION private.consult_booking_notice();

CREATE FUNCTION private.consult_sweep(_c uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rec record; point timestamptz:=clock_timestamp();
BEGIN
 UPDATE private.instant_requests SET state='expired'
 WHERE state='queued' AND expires_at<=point AND (_c IS NULL OR counselor=_c);
 FOR rec IN SELECT b.id FROM private.instant_requests r JOIN public.bookings b ON r.booking=b.id
   WHERE b.status='pending_payment' AND b.payment_status='unpaid' AND b.paid_at IS NULL
   AND b.payment_due_at<=point AND (_c IS NULL OR r.counselor=_c)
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
REVOKE ALL ON FUNCTION private.consult_sweep(uuid) FROM PUBLIC,anon,authenticated,service_role;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
  PERFORM cron.schedule('daon-consult-expire','* * * * *','SELECT private.consult_sweep()');
 END IF;
END $$;

CREATE FUNCTION public.instant_consult(_actor uuid,_action text,_counselor uuid DEFAULT NULL,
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
      WHERE id=r.booking AND user_id=a AND status='pending_payment' AND payment_status='unpaid' AND paid_at IS NULL;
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
     slot:=date_trunc('minute',point AT TIME ZONE 'Asia/Seoul')+interval '6 minutes';
     bid:=gen_random_uuid();
     SELECT option_id INTO opt FROM private.counselor_booking_options WHERE counselor_id=t.id;
     UPDATE private.instant_requests SET state='accepted',accepted_at=point,booking=bid WHERE id=r.id;
     INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,party_size,price,status,booking_option_id,payment_due_at)
       VALUES(bid,r.customer,t.id,slot::date,slot::time,30,1,r.quoted,'pending_payment',opt,point+interval '5 minutes');
     -- A person already waiting behind a 30-minute session must not time out
     -- during its hold. Keep the original place for 15 minutes after that hold.
     UPDATE private.instant_requests SET expires_at=greatest(expires_at,(slot AT TIME ZONE 'Asia/Seoul')+interval '45 minutes')
       WHERE counselor=t.id AND owner_id=a AND state='queued' AND expires_at>point;
     PERFORM private.consult_notify(r.customer,'accept:'||r.id,'/instant','실시간 상담 수락','5분 안에 입금 보고 후 상담방에 입장해 주세요.');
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
REVOKE ALL ON FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer) TO authenticated;
CREATE FUNCTION public.consult_room(_actor uuid,_booking uuid,_action text,_body text DEFAULT NULL,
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
 stage:=CASE WHEN b.status='cancelled' OR b.payment_status='refunded' OR (b.status='pending_payment' AND instant IS NOT NULL AND point>=b.payment_due_at) THEN 'cancelled'
   WHEN b.status='completed' OR s.finished_at IS NOT NULL THEN 'ended'
   WHEN b.status<>'confirmed' OR b.payment_status<>'paid' OR b.paid_at IS NULL THEN 'unpaid'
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
REVOKE ALL ON FUNCTION public.consult_room(uuid,uuid,text,text,uuid,bigint,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.consult_room(uuid,uuid,text,text,uuid,bigint,bigint) TO authenticated;
COMMIT;
