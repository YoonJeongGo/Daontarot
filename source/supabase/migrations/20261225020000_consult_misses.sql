-- Instant consultation exceptions. No charge, transfer or automatic fault
-- finding. The end of the actual room (or the reserved interval, if neither
-- party joined) is the first instant at which non-delivery can be reviewed.
BEGIN;

-- The open queue is derived from existing evidence, including old tickets
-- and overdue requests even when pg_cron is not available. Only decisions
-- write rows. Never copy chat contents, bank details or free text to clients.
CREATE TABLE private.consult_miss_reviews (
  request_id uuid NOT NULL REFERENCES private.instant_requests(id),
  step smallint NOT NULL,
  action text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('unanswered','teacher_absent','both_absent')),
  occurred_at timestamptz NOT NULL,
  amount integer NOT NULL CHECK (amount >= 0),
  reviewer_id uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  acknowledged boolean NOT NULL,
  PRIMARY KEY (request_id, step),
  CHECK ((step=1 AND action IN ('close','approve_refund')) OR (step=2 AND action='record_refund')),
  CHECK ((kind='unanswered') = (amount=0)),
  CHECK (action='close' OR (acknowledged AND amount>0))
);
ALTER TABLE private.consult_miss_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.consult_miss_reviews FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX instant_missed_deadlines ON private.instant_requests(expires_at DESC,id DESC)
  WHERE state IN ('queued','expired');

CREATE VIEW private.consult_miss_cases AS
  SELECT r.id, r.customer, r.counselor, r.owner_id, r.booking,
         'unanswered'::text AS kind, r.expires_at AS occurred_at, 0 AS amount,
         'open'::text AS status, NULL::text AS reason, NULL::uuid AS reviewer_id,
         NULL::timestamptz AS reviewed_at
  FROM private.instant_requests r
  WHERE r.state IN ('queued','expired') AND r.expires_at<=statement_timestamp()
    AND NOT EXISTS (SELECT FROM private.consult_miss_reviews e WHERE e.request_id=r.id)
  UNION ALL
  SELECT r.id, r.customer, r.counselor, r.owner_id, r.booking,
         CASE WHEN s.guest_joined THEN 'teacher_absent' ELSE 'both_absent' END,
         deadline.ends_at, b.price, 'open', NULL, NULL, NULL
  FROM private.instant_requests r
  JOIN public.bookings b ON b.id=r.booking AND b.user_id=r.customer AND b.tarotist_id=r.counselor
  LEFT JOIN private.consult_sessions s ON s.booking_id=r.booking
  CROSS JOIN LATERAL (SELECT coalesce(s.ends_at,
    ((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul') + make_interval(mins=>b.duration_min)
  ) AS ends_at) deadline
  WHERE r.state='accepted' AND b.is_instant AND b.payment_environment='live'
    AND b.payment_route='self_report' AND b.price=r.quoted
    AND b.status='confirmed' AND b.payment_status='paid' AND b.paid_at IS NOT NULL
    AND b.refunded_at IS NULL AND coalesce(b.refund_amount,0)=0
    AND (s.booking_id IS NULL OR
      ((s.customer,s.teacher,s.counselor)=(r.customer,r.owner_id,r.counselor)
       AND NOT s.teacher_joined AND s.started_at IS NULL AND s.finished_at IS NULL))
    AND deadline.ends_at<=statement_timestamp()
    AND NOT EXISTS (SELECT FROM private.consult_miss_reviews e WHERE e.request_id=r.id)
  UNION ALL
  SELECT r.id, r.customer, r.counselor, r.owner_id, r.booking,
         e.kind, e.occurred_at, e.amount,
         CASE e.action WHEN 'close' THEN 'closed' WHEN 'approve_refund' THEN 'refund_pending'
              WHEN 'record_refund' THEN 'refunded' END,
         e.reason, e.reviewer_id, e.reviewed_at
  FROM private.consult_miss_reviews e JOIN private.instant_requests r ON r.id=e.request_id
  WHERE NOT EXISTS (SELECT FROM private.consult_miss_reviews newer
                    WHERE newer.request_id=e.request_id AND newer.step>e.step);
REVOKE ALL ON private.consult_miss_cases FROM PUBLIC,anon,authenticated,service_role;

-- A generic payment toggle or manual completion must not silently make an
-- unresolved absence disappear. Approved refunds are immutable except for
-- the one transition attested by the second private review row. No
-- client-set session variable or role-name shortcut authorizes a transition.
CREATE FUNCTION private.guard_consult_miss() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE decision text;
BEGIN
  IF NOT OLD.is_instant OR OLD.paid_at IS NULL OR OLD.payment_environment<>'live'
    OR OLD.payment_route<>'self_report'
    OR ROW(NEW.status,NEW.payment_status,NEW.paid_at,NEW.refund_amount,NEW.refunded_at,
           NEW.refund_policy_applied,NEW.cancelled_at,NEW.refund_note)
       IS NOT DISTINCT FROM
       ROW(OLD.status,OLD.payment_status,OLD.paid_at,OLD.refund_amount,OLD.refunded_at,
           OLD.refund_policy_applied,OLD.cancelled_at,OLD.refund_note) THEN
    RETURN NEW;
  END IF;
  SELECT e.action INTO decision FROM private.instant_requests r
    JOIN private.consult_miss_reviews e ON e.request_id=r.id WHERE r.booking=OLD.id
    ORDER BY e.step DESC LIMIT 1;
  IF decision IS NULL THEN
    IF OLD.status='confirmed' AND OLD.payment_status='paid' AND OLD.refunded_at IS NULL
       AND coalesce(OLD.refund_amount,0)=0 AND EXISTS (
       SELECT FROM private.instant_requests r
       LEFT JOIN private.consult_sessions s ON s.booking_id=r.booking
       WHERE r.booking=OLD.id AND NOT coalesce(s.teacher_joined,false)
         AND s.started_at IS NULL AND s.finished_at IS NULL
         AND coalesce(s.ends_at, ((OLD.booking_date+OLD.booking_time) AT TIME ZONE 'Asia/Seoul')
                       + make_interval(mins=>OLD.duration_min)) <= statement_timestamp()
    ) THEN RAISE EXCEPTION '미입장 검토 화면에서 먼저 확인해 주세요.'; END IF;
    RETURN NEW;
  END IF;
  IF decision='close' THEN RETURN NEW; END IF;
  IF NEW.status='cancelled' AND NEW.paid_at=OLD.paid_at AND NEW.refund_amount=OLD.price
     AND NEW.refund_policy_applied='full' AND NEW.cancelled_at IS NOT NULL THEN
    IF decision='approve_refund' AND OLD.status='confirmed' AND NEW.payment_status='paid'
       AND NEW.refunded_at IS NULL THEN RETURN NEW; END IF;
    IF decision='record_refund' AND OLD.status='cancelled' AND OLD.payment_status='paid'
       AND NEW.cancelled_at=OLD.cancelled_at AND NEW.payment_status='refunded'
       AND NEW.refunded_at IS NOT NULL THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION '실시간 상담 환불 기록은 미입장 검토 화면에서 확인해 주세요.';
END $$;
REVOKE ALL ON FUNCTION private.guard_consult_miss() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER z_consult_miss_guard BEFORE UPDATE ON public.bookings
  FOR EACH ROW WHEN (OLD.is_instant AND OLD.paid_at IS NOT NULL)
  EXECUTE FUNCTION private.guard_consult_miss();

CREATE FUNCTION public.consult_misses(
  _actor uuid, _action text DEFAULT 'list', _request uuid DEFAULT NULL,
  _reason text DEFAULT NULL, _expected_amount integer DEFAULT NULL,
  _offset integer DEFAULT 0, _booking uuid DEFAULT NULL, _filter text DEFAULT 'open',
  _acknowledge boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid:=auth.uid(); ticket private.instant_requests; b public.bookings;
  entry private.consult_miss_cases; prior private.consult_miss_reviews;
  explanation text:=regexp_replace(coalesce(_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
  result jsonb; more boolean;
BEGIN
  IF a IS NULL OR _actor IS DISTINCT FROM a OR _action IS NULL
     OR _action NOT IN ('list','mine','close','approve_refund','record_refund')
     OR (_action<>'mine' AND private.has_role(a,'admin') IS NOT TRUE) THEN
    RAISE EXCEPTION 'AUTH' USING ERRCODE='42501';
  END IF;

  -- Deliberately omit the reviewer's identity, internal notes, user ids,
  -- ticket ids and any indication of another person's booking existence.
  IF _action='mine' THEN
    IF _booking IS NULL THEN RAISE EXCEPTION 'INVALID'; END IF;
    SELECT jsonb_build_object('bookingId',c.booking,'kind',c.kind,'occurredAt',c.occurred_at,
      'amount',c.amount,'status',c.status,'guestJoined',c.kind='teacher_absent','teacherJoined',false)
    INTO result FROM private.consult_miss_cases c
    WHERE c.booking=_booking AND (c.customer=a OR (c.owner_id=a AND EXISTS (
      SELECT FROM public.tarotists t WHERE t.id=c.counselor AND t.user_id=a)));
    RETURN jsonb_build_object('actorId',a,'items',CASE WHEN result IS NULL THEN '[]'::jsonb
                                          ELSE jsonb_build_array(result) END,'hasMore',false);
  END IF;

  IF _action='list' THEN
    IF _offset IS NULL OR _offset<0 OR _filter IS NULL
       OR _filter NOT IN ('open','closed','refund_pending','refunded','all') THEN RAISE EXCEPTION 'INVALID'; END IF;
  ELSE
    IF _request IS NULL OR char_length(explanation) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'INVALID'; END IF;
    IF _action<>'close' AND (_acknowledge IS NOT TRUE OR coalesce(_expected_amount,0)<=0) THEN
      RAISE EXCEPTION 'ACK_REQUIRED';
    END IF;
    -- Match accept/withdraw lock order. Room membership, payment and the new
    -- decision are checked while the booking row is locked for this transaction.
    SELECT * INTO ticket FROM private.instant_requests WHERE id=_request FOR UPDATE;
    IF NOT FOUND OR (_booking IS NOT NULL AND _booking IS DISTINCT FROM ticket.booking) THEN
      RAISE EXCEPTION 'CHANGED';
    END IF;
    IF ticket.booking IS NOT NULL THEN
      SELECT * INTO b FROM public.bookings WHERE id=ticket.booking FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CHANGED'; END IF;
    END IF;
    SELECT * INTO entry FROM private.consult_miss_cases WHERE id=ticket.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CHANGED'; END IF;
    IF _action<>'close' AND (entry.kind='unanswered' OR entry.amount IS DISTINCT FROM _expected_amount) THEN
      RAISE EXCEPTION 'AMOUNT_CHANGED';
    END IF;
    SELECT * INTO prior FROM private.consult_miss_reviews WHERE request_id=ticket.id AND action=_action;
    IF FOUND THEN
      IF prior.reviewer_id<>a OR prior.reason<>explanation THEN RAISE EXCEPTION 'CHANGED'; END IF;
      -- A lost response can be retried. Return the current state without writing.
    ELSE
      IF _action='record_refund' THEN
        IF entry.status<>'refund_pending' OR b.status<>'cancelled' OR b.payment_status<>'paid'
          OR b.paid_at IS NULL OR b.refunded_at IS NOT NULL OR b.refund_amount IS DISTINCT FROM entry.amount
          OR b.price IS DISTINCT FROM entry.amount OR b.payment_environment<>'live'
          OR b.payment_route<>'self_report' OR b.refund_policy_applied IS DISTINCT FROM 'full' THEN
          RAISE EXCEPTION 'CHANGED';
        END IF;
      ELSIF entry.status<>'open' THEN RAISE EXCEPTION 'CHANGED';
      END IF;
      IF ticket.state='queued' THEN
        UPDATE private.instant_requests SET state='expired' WHERE id=ticket.id;
      END IF;
      INSERT INTO private.consult_miss_reviews
        (request_id,step,action,kind,occurred_at,amount,reviewer_id,reason,acknowledged)
      VALUES(ticket.id,CASE WHEN _action='record_refund' THEN 2 ELSE 1 END,
        _action,entry.kind,entry.occurred_at,entry.amount,a,explanation,_action<>'close');
      IF _action='approve_refund' THEN
        -- This is an operator-attested full refund payable for an undelivered
        -- live, self-reported instant session. It does not enable generic
        -- cancellation overrides or declare that money has moved.
        -- Reserve the normal cancellation event key first. The generic
        -- unreported-deposit warning would contradict this verified decision.
        PERFORM private.consult_notify(ticket.customer,'cancel:'||b.id,'/consult-room/'||b.id,
          '실시간 상담 전액 환불 예정','환불이 승인됐습니다. 실제 환불이 끝나면 다시 안내할게요.');
        UPDATE public.bookings SET status='cancelled', cancelled_at=clock_timestamp(),
          cancel_reason='실시간 상담 미진행 확인', refund_policy_applied='full', refund_amount=b.price
          WHERE id=b.id AND status='confirmed' AND payment_status='paid' AND refunded_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'CHANGED'; END IF;
      ELSIF _action='record_refund' THEN
        PERFORM public.set_booking_payment_status(b.id,'refunded',entry.amount,
          '실시간 상담 미진행 · 전액 환불 기록');
        IF NOT EXISTS (SELECT FROM public.bookings x WHERE x.id=b.id AND x.status='cancelled'
          AND x.payment_status='refunded' AND x.refunded_at IS NOT NULL
          AND x.refund_amount=entry.amount AND x.paid_at=b.paid_at) THEN RAISE EXCEPTION 'CHANGED'; END IF;
      END IF;
      IF ticket.booking IS NOT NULL AND _action<>'approve_refund' THEN
        PERFORM private.consult_notify(ticket.customer,'miss:'||ticket.id||':'||_action,'/consult-room/'||ticket.booking,
          CASE _action WHEN 'record_refund' THEN '실시간 상담 환불 완료 안내'
                       ELSE '실시간 상담 미입장 검토 종료' END,
          CASE _action WHEN 'record_refund' THEN '운영자가 환불 완료를 기록했습니다. 입금 내역을 확인해 주세요.'
                       ELSE '환불 없이 검토를 마쳤습니다. 추가 확인이 필요하면 고객센터로 문의해 주세요.' END);
      END IF;
    END IF;
  END IF;
  -- Mutations always return the new state, even if it left the original filter.
  WITH page AS (
    SELECT c.* FROM private.consult_miss_cases c
    WHERE (_request IS NULL OR c.id=_request) AND (_booking IS NULL OR c.booking=_booking)
      AND (_action<>'list' OR _filter='all' OR c.status=_filter)
    ORDER BY (_filter='open' AND c.amount>0) DESC,c.occurred_at DESC,c.id DESC LIMIT 31 OFFSET CASE WHEN _action='list' THEN _offset ELSE 0 END
  ), numbered AS (
    SELECT p.*,row_number() OVER (ORDER BY (_filter='open' AND p.amount>0) DESC,p.occurred_at DESC,p.id DESC) AS rn FROM page p
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'bookingId',c.booking,'counselorId',c.counselor,'counselorName',t.name,
      'ownerId',c.owner_id,'customerId',c.customer,'customerName',coalesce(nullif(p.nickname,''),nullif(p.display_name,''),'고객'),
      'requestedAt',r.created_at,'acceptedAt',r.accepted_at,'reportedAt',pay.paid_at,'depositor',pay.depositor_name,
      'history',coalesce((SELECT jsonb_agg(jsonb_build_object('action',h.action,'reason',h.reason,
        'reviewerId',h.reviewer_id,'reviewedAt',h.reviewed_at) ORDER BY h.step)
        FROM private.consult_miss_reviews h WHERE h.request_id=c.id),'[]'),
      'kind',c.kind,'occurredAt',c.occurred_at,'amount',c.amount,'guestJoined',c.kind='teacher_absent',
      'teacherJoined',false,'status',c.status,'reason',c.reason,'reviewerId',c.reviewer_id,'reviewedAt',c.reviewed_at
    ) ORDER BY c.rn) FILTER (WHERE c.rn<=30),'[]'::jsonb), count(*)>30
  INTO result,more FROM numbered c JOIN public.tarotists t ON t.id=c.counselor
    JOIN private.instant_requests r ON r.id=c.id
    LEFT JOIN public.bookings pay ON pay.id=c.booking
    LEFT JOIN public.profiles p ON p.user_id=c.customer;
  RETURN jsonb_build_object('actorId',a,'items',result,'hasMore',more);
END $$;
REVOKE ALL ON FUNCTION public.consult_misses(uuid,text,uuid,text,integer,integer,uuid,text,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.consult_misses(uuid,text,uuid,text,integer,integer,uuid,text,boolean)
  TO authenticated;

-- Home panel shows the outstanding workload. A teacher's context shows a
-- separate 30-day history, tied to the same owner. Counts do not assert fault.
CREATE FUNCTION public.consult_review_summary(_actor uuid,_counselor uuid DEFAULT NULL,_owner uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR _actor IS DISTINCT FROM auth.uid() OR NOT coalesce(private.has_role(auth.uid(),'admin'),false)
 THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 IF _counselor IS NOT NULL AND NOT EXISTS(SELECT FROM public.tarotists WHERE id=_counselor AND user_id=_owner)
 THEN RAISE EXCEPTION 'CHANGED'; END IF;
 SELECT jsonb_build_object('actorId',_actor,'counselorId',_counselor,'ownerId',_owner,
   'unanswered',count(*) FILTER(WHERE (_counselor IS NOT NULL OR status='open') AND kind='unanswered'),
   'teacherAbsent',count(*) FILTER(WHERE (_counselor IS NOT NULL OR status='open') AND kind='teacher_absent'),
   'bothAbsent',count(*) FILTER(WHERE (_counselor IS NOT NULL OR status='open') AND kind='both_absent'),
   'pending',count(*) FILTER(WHERE status='refund_pending'))
 INTO result FROM private.consult_miss_cases
 WHERE (_counselor IS NULL AND status IN ('open','refund_pending')) OR
       (_counselor IS NOT NULL AND counselor=_counselor AND owner_id=_owner
          AND occurred_at>=statement_timestamp()-interval '30 days');
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.consult_review_summary(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.consult_review_summary(uuid,uuid,uuid) TO authenticated;
COMMIT;
