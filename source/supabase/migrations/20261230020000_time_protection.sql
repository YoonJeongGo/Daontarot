-- Booking-scoped help for scheduled and instant consultations. Presence and
-- first-message times help a human reviewer. They do not prove service delivery.
BEGIN;

ALTER TABLE private.consult_sessions
  ADD COLUMN guest_joined_at timestamptz,
  ADD COLUMN teacher_joined_at timestamptz;
CREATE FUNCTION private.capture_consult_join() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.guest_joined AND NOT OLD.guest_joined THEN NEW.guest_joined_at:=clock_timestamp(); END IF;
  IF NEW.teacher_joined AND NOT OLD.teacher_joined THEN NEW.teacher_joined_at:=clock_timestamp(); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.capture_consult_join() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER capture_consult_join BEFORE UPDATE OF guest_joined,teacher_joined
ON private.consult_sessions FOR EACH ROW EXECUTE FUNCTION private.capture_consult_join();

CREATE TABLE private.consult_time_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking uuid NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
  customer uuid NOT NULL, teacher uuid NOT NULL, counselor uuid NOT NULL,
  issue text NOT NULL CHECK (issue IN ('late','silent','disconnected')),
  remedy text NOT NULL CHECK (remedy IN ('help','alternative','refund')),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  escalated_at timestamptz, original_remedy text CHECK(original_remedy IN ('help','alternative')),
  response text CHECK (response IN ('delayed','connected','disconnected','absent')),
  responded_at timestamptz,
  decision text CHECK (decision IN ('assisted','close','approve')),
  reviewer uuid, reviewed_at timestamptz, internal_note text,
  CHECK ((response IS NULL)=(responded_at IS NULL)),
  CHECK ((decision IS NULL)=(reviewed_at IS NULL)),
  CHECK (customer<>teacher)
);
CREATE INDEX consult_time_queue ON private.consult_time_cases(opened_at,id) WHERE decision IS NULL;
ALTER TABLE private.consult_time_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.consult_time_cases FROM PUBLIC,anon,authenticated,service_role;

-- A refund recorded by another route is authoritative. Neither an existing
-- instant absence nor its payment can be approved twice through this queue.
CREATE VIEW private.consult_time_status AS
SELECT c.*, b.price, b.is_instant, t.name AS counselor_name,
  coalesce(r.accepted_at,(b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul') AS opens_at,
  coalesce(s.ends_at,((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul')+
    make_interval(mins=>b.duration_min)) AS ends_at,
  coalesce(s.guest_joined,false) AS guest_joined, coalesce(s.teacher_joined,false) AS teacher_joined,
  s.guest_joined_at, s.teacher_joined_at, s.finished_at,
  CASE WHEN b.refunded_at IS NOT NULL OR b.payment_status='refunded' THEN 'refunded'
    WHEN c.decision='approve' OR (b.status='cancelled' AND coalesce(b.refund_amount,0)>0) THEN 'pending'
    ELSE coalesce(c.decision,'open') END AS status,
  EXISTS(SELECT FROM private.consult_miss_cases m WHERE m.booking=b.id AND m.status='open') AS automatic_miss
FROM private.consult_time_cases c JOIN public.bookings b ON b.id=c.booking
  JOIN public.tarotists t ON t.id=c.counselor
  LEFT JOIN private.instant_requests r ON r.booking=c.booking
  LEFT JOIN private.consult_sessions s ON s.booking_id=c.booking
    AND (s.customer,s.teacher,s.counselor)=(c.customer,c.teacher,c.counselor);
REVOKE ALL ON private.consult_time_status FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.consult_time_protection(
  _actor uuid, _action text, _booking uuid DEFAULT NULL, _issue text DEFAULT NULL,
  _remedy text DEFAULT NULL, _note text DEFAULT NULL, _amount integer DEFAULT NULL,
  _ack boolean DEFAULT false, _offset integer DEFAULT 0, _history boolean DEFAULT false,
  _case uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid:=auth.uid(); b public.bookings; bound_teacher uuid; c private.consult_time_cases;
  admin_action boolean:=_action IN ('list','assisted','close','approve');
  opens timestamptz; note text:=regexp_replace(coalesce(_note,''),'^[[:space:]]+|[[:space:]]+$','','g');
  rows_json jsonb; more boolean; recipient uuid; changed boolean:=false;
BEGIN
  IF a IS NULL OR a IS DISTINCT FROM _actor OR _action IS NULL OR
      _action NOT IN ('mine','request','escalate','respond','list','assisted','close','approve')
      OR (admin_action AND private.has_role(a,'admin') IS NOT TRUE)
    THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
  IF _offset IS NULL OR _offset<0 OR _history IS NULL OR
      (_action<>'list' AND (_offset<>0 OR _booking IS NULL))
    THEN RAISE EXCEPTION 'INVALID'; END IF;
  IF _action<>'list' THEN
    -- Every mutation takes the booking lock first, including refund approval.
    IF _action='mine' THEN
      SELECT * INTO b FROM public.bookings WHERE id=_booking;
    ELSE
      SELECT bk.* INTO b FROM public.bookings bk JOIN public.tarotists t ON t.id=bk.tarotist_id
        WHERE bk.id=_booking AND (admin_action OR a IN (bk.user_id,t.user_id)) FOR UPDATE OF bk;
    END IF;
    SELECT user_id INTO bound_teacher FROM public.tarotists WHERE id=b.tarotist_id;
    SELECT * INTO c FROM private.consult_time_cases WHERE booking=b.id;
    IF b.id IS NULL OR b.payment_environment IS DISTINCT FROM 'live' OR (NOT admin_action AND (
      bound_teacher IS NULL OR b.user_id IS NULL OR bound_teacher=b.user_id OR a NOT IN (bound_teacher,b.user_id)
      OR (c.id IS NOT NULL AND (c.teacher,c.customer,c.counselor)
        IS DISTINCT FROM (bound_teacher,b.user_id,b.tarotist_id))
      OR EXISTS(SELECT FROM private.consult_sessions s WHERE s.booking_id=b.id AND
        (s.teacher,s.customer,s.counselor) IS DISTINCT FROM (bound_teacher,b.user_id,b.tarotist_id))
      OR EXISTS(SELECT FROM private.instant_requests r WHERE r.booking=b.id AND
        (r.owner_id,r.customer,r.counselor) IS DISTINCT FROM (bound_teacher,b.user_id,b.tarotist_id))
    )) THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;

    IF _action='request' THEN
      IF a<>b.user_id THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
      IF _issue IS NULL OR _issue NOT IN ('late','silent','disconnected')
        OR _remedy IS NULL OR _remedy NOT IN ('help','alternative','refund')
        THEN RAISE EXCEPTION 'INVALID'; END IF;
      opens:=CASE WHEN b.is_instant THEN
        (SELECT r.accepted_at FROM private.instant_requests r WHERE r.booking=b.id AND r.state='accepted')
        ELSE (b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul' END;
      IF c.id IS NOT NULL THEN
        IF c.issue<>_issue OR c.remedy<>_remedy THEN RAISE EXCEPTION 'CHANGED'; END IF;
      ELSE
        IF opens IS NULL OR clock_timestamp()<opens OR b.status NOT IN ('confirmed','completed')
          OR b.payment_status IS DISTINCT FROM 'paid' OR b.paid_at IS NULL OR b.price<=0
          OR coalesce(b.refund_amount,0)>0 OR b.refunded_at IS NOT NULL
          THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
        INSERT INTO private.consult_time_cases(booking,customer,teacher,counselor,issue,remedy)
          VALUES (b.id,a,bound_teacher,b.tarotist_id,_issue,_remedy) RETURNING * INTO c;
        changed:=true;
      END IF;
    ELSIF _action<>'mine' THEN
      IF c.id IS NULL OR _case IS DISTINCT FROM c.id THEN RAISE EXCEPTION 'CHANGED'; END IF;
      IF _action='escalate' THEN
        IF a<>b.user_id THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
        IF _ack IS NOT TRUE THEN RAISE EXCEPTION 'INVALID'; END IF;
        IF c.remedy<>'refund' THEN
          IF c.decision IS NOT NULL OR b.refunded_at IS NOT NULL OR coalesce(b.refund_amount,0)>0
            OR b.status NOT IN ('confirmed','completed') THEN RAISE EXCEPTION 'CHANGED'; END IF;
          UPDATE private.consult_time_cases SET original_remedy=remedy,remedy='refund',
            escalated_at=clock_timestamp() WHERE id=c.id;
          changed:=true;
        END IF;
      ELSIF _action='respond' THEN
        IF a<>c.teacher THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
        IF _issue IS NULL OR _issue NOT IN ('delayed','connected','disconnected','absent')
          THEN RAISE EXCEPTION 'INVALID'; END IF;
        IF c.response IS NULL AND c.decision IS NULL AND b.refunded_at IS NULL AND coalesce(b.refund_amount,0)=0 THEN
          UPDATE private.consult_time_cases SET response=_issue,responded_at=clock_timestamp() WHERE id=c.id;
        ELSIF c.response IS DISTINCT FROM _issue THEN RAISE EXCEPTION 'CHANGED'; END IF;
      ELSE
        IF char_length(note) NOT BETWEEN 5 AND 300 OR _ack IS NOT TRUE THEN RAISE EXCEPTION 'INVALID'; END IF;
        IF c.decision IS NOT NULL THEN
          IF (c.decision,c.reviewer,c.internal_note) IS DISTINCT FROM (_action,a,note)
              OR (_action='approve' AND _amount IS DISTINCT FROM b.price) THEN RAISE EXCEPTION 'CHANGED'; END IF;
        ELSE
          -- Protect against a late teacher response or a changed remedy during review.
          IF c.remedy IS DISTINCT FROM _remedy OR c.response IS DISTINCT FROM _issue OR
            b.refunded_at IS NOT NULL OR coalesce(b.refund_amount,0)>0 OR
            (b.user_id,b.tarotist_id) IS DISTINCT FROM (c.customer,c.counselor)
            THEN RAISE EXCEPTION 'CHANGED'; END IF;
          IF _action='approve' THEN
            IF c.remedy<>'refund' OR _amount IS DISTINCT FROM b.price OR b.price<=0
              OR b.payment_status IS DISTINCT FROM 'paid' OR b.paid_at IS NULL OR b.status NOT IN ('confirmed','completed')
              THEN RAISE EXCEPTION 'CHANGED'; END IF;
            IF EXISTS(SELECT FROM private.consult_miss_cases m WHERE m.booking=b.id AND m.status='open')
              THEN RAISE EXCEPTION 'MISS'; END IF;
            PERFORM private.approve_time_refund(b.id,b.price);
          END IF;
          UPDATE private.consult_time_cases SET decision=_action,reviewer=a,reviewed_at=clock_timestamp(),
            internal_note=note WHERE id=c.id;
          changed:=true;
        END IF;
      END IF;
    END IF;
    IF changed THEN
      IF _action IN ('request','escalate') THEN
        INSERT INTO public.notifications(user_id,title,body,type,booking_id)
          SELECT DISTINCT ur.user_id,'상담 시간 보호 요청','상담 관리에서 입장 및 진행 기록을 검토해 주세요.','ops_booking',b.id
          FROM public.user_roles ur WHERE ur.role='admin';
      END IF;
      FOREACH recipient IN ARRAY ARRAY[c.customer,c.teacher] LOOP
        IF recipient=c.teacher AND c.teacher IS DISTINCT FROM bound_teacher THEN CONTINUE; END IF;
        PERFORM private.consult_notify(recipient,'time:'||c.id||':'||_action,'/consult-room/'||c.booking,
          CASE WHEN _action='request' THEN '상담 시간 보호 요청 접수' ELSE '상담 시간 보호 처리 안내' END,
          '상담방에서 시간 보호 처리 상태를 확인해 주세요.');
      END LOOP;
      UPDATE public.consult_signals SET revision=revision+1 WHERE booking_id=b.id;
    END IF;
  END IF;

  -- Participants never receive private notes. No role receives message content. Only
  -- administrators need booking evidence. Historical joins can have no clock.
  WITH chosen AS (
    SELECT * FROM private.consult_time_status v
     WHERE CASE WHEN _action='list' THEN (v.status<>'open')=_history ELSE v.booking=_booking END
     ORDER BY CASE WHEN _history THEN v.opened_at END DESC,v.opened_at,v.id
     OFFSET _offset LIMIT 21
  ), page AS (
    SELECT *,row_number() OVER (ORDER BY CASE WHEN _history THEN opened_at END DESC,opened_at,id) AS n FROM chosen
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
     'id',v.id,'bookingId',v.booking,'openedAt',v.opened_at,'issue',v.issue,'remedy',v.remedy,
     'status',v.status,'escalatedAt',v.escalated_at,'originalRemedy',v.original_remedy,'reviewedAt',v.reviewed_at,'responded',v.response IS NOT NULL,
     'response',CASE WHEN admin_action OR a=v.teacher THEN v.response END
    ) || CASE WHEN admin_action THEN jsonb_build_object(
     'amount',v.price,'counselor',v.counselor_name,'instant',v.is_instant,'automaticMiss',v.automatic_miss,
     'opensAt',v.opens_at,'endsAt',v.ends_at,'finishedAt',v.finished_at,
     'guestJoined',v.guest_joined,'teacherJoined',v.teacher_joined,
     'guestJoinedAt',v.guest_joined_at,'teacherJoinedAt',v.teacher_joined_at,
     'guestFirstAt',(SELECT min(sent_at) FROM private.consult_texts WHERE booking_id=v.booking AND sender=v.customer),
     'teacherFirstAt',(SELECT min(sent_at) FROM private.consult_texts WHERE booking_id=v.booking AND sender=v.teacher),
     'note',v.internal_note,'reviewer',v.reviewer
    ) ELSE '{}'::jsonb END ORDER BY v.n) FILTER(WHERE v.n<=20),'[]'::jsonb),
    count(*)>20 INTO rows_json,more FROM page v;
  RETURN jsonb_build_object('actorId',a,'items',rows_json,'hasMore',more);
END $$;
REVOKE ALL ON FUNCTION public.consult_time_protection(uuid,text,uuid,text,text,text,integer,boolean,integer,boolean,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.consult_time_protection(uuid,text,uuid,text,text,text,integer,boolean,integer,boolean,uuid)
  TO authenticated;
COMMIT;
