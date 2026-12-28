-- A participant's block is evidence for review, never a platform penalty by itself.
BEGIN;
CREATE VIEW private.review_blocks AS
 SELECT b.tarotist_id AS counselor,b.customer_id AS customer,'booking'::text AS channel,
        b.updated_at,b.reason_code AS category,b.internal_note AS note
 FROM public.tarotist_customer_blocks b WHERE b.is_active
 UNION ALL
 SELECT r.counselor_id,r.customer_id,'inquiry',q.updated_at,'inquiry',q.reason
 FROM private.inquiry_rooms r JOIN private.inquiry_restrictions q ON q.room_id=r.id
 JOIN public.tarotists t ON t.id=r.counselor_id AND t.user_id=r.counselor_user_id
 WHERE q.sender_id=r.customer_id AND q.actor_id=r.counselor_user_id AND q.authority='participant' AND q.active;
REVOKE ALL ON private.review_blocks FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE private.customer_discipline_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),customer uuid NOT NULL REFERENCES auth.users(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),nonce uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),created_at timestamptz NOT NULL,
 action text NOT NULL CHECK(action IN ('warn','suspend','lift')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 300),
 days integer,until_at timestamptz,
 CHECK(actor_id<>customer), UNIQUE(customer,revision), UNIQUE(actor_id,nonce),
 CHECK((action='suspend' AND days IS NOT NULL AND days BETWEEN 1 AND 30 AND until_at>created_at AND until_at IS NOT NULL)
       OR (action<>'suspend' AND days IS NULL AND until_at IS NULL))
);
ALTER TABLE private.customer_discipline_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.customer_discipline_events FROM PUBLIC,anon,authenticated,service_role;

-- A directory contains counts and display names only. A free-text search never
-- interprets SQL wildcard characters. History remains reachable after unblocking.
CREATE FUNCTION public.consult_directory(_actor uuid,_filter text DEFAULT 'teachers',_search text DEFAULT '',_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; needle text:=lower(btrim(_search)); at_time timestamptz:=clock_timestamp();
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM _actor OR NOT coalesce(private.has_role(auth.uid(),'admin'),false)
 THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 IF _filter IS NULL OR _filter NOT IN ('teachers','blocked','restricted','customers') OR needle IS NULL
 OR length(needle)>80 OR _offset IS NULL OR _offset<0 THEN RAISE EXCEPTION 'INVALID'; END IF;
 WITH blocks AS MATERIALIZED (SELECT counselor,customer,channel FROM private.review_blocks),
 subjects AS (
 SELECT t.id,t.name AS label,t.user_id AS owner,private.teacher_active_until(t.id,t.user_id,at_time) AS until_at
 FROM public.tarotists t WHERE _filter<>'customers'
 UNION ALL
 SELECT c.customer,coalesce(nullif(p.nickname,''),nullif(p.display_name,''),'고객'),c.customer,
        CASE WHEN e.until_at>at_time THEN e.until_at END
 FROM (SELECT customer FROM blocks UNION SELECT customer FROM private.customer_discipline_events) c
 LEFT JOIN public.profiles p ON p.user_id=c.customer
 LEFT JOIN LATERAL (SELECT until_at FROM private.customer_discipline_events d WHERE d.customer=c.customer
                     ORDER BY d.revision DESC LIMIT 1) e ON true WHERE _filter='customers'
 ), totals AS (
 SELECT CASE WHEN _filter='customers' THEN customer ELSE counselor END AS target,
        count(*) FILTER(WHERE channel='booking') AS reservations,count(*) FILTER(WHERE channel='inquiry') AS messages
 FROM blocks GROUP BY 1
 ), found AS (
 SELECT s.*,coalesce(t.reservations,0) AS reservations,coalesce(t.messages,0) AS messages
 FROM subjects s LEFT JOIN totals t ON t.target=s.id
 WHERE (needle='' OR strpos(lower(s.label),needle)>0 OR strpos(s.id::text,needle)>0)
 AND (_filter<>'blocked' OR t.target IS NOT NULL) AND (_filter<>'restricted' OR s.until_at IS NOT NULL)
 ORDER BY s.until_at NULLS LAST,s.label,s.id LIMIT 31 OFFSET _offset
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'label',label,'ownerId',owner,'activeUntil',until_at,
   'bookingBlocks',reservations,'inquiryBlocks',messages) ORDER BY until_at NULLS LAST,label,id),'[]')
 INTO result FROM found;
 RETURN jsonb_build_object('actorId',_actor,'items',result-30,'hasMore',jsonb_array_length(result)>30);
END $$;

CREATE FUNCTION public.customer_discipline(_actor uuid,_customer uuid,_action text DEFAULT 'list',
 _reason text DEFAULT NULL,_days integer DEFAULT NULL,_expected integer DEFAULT NULL,_nonce uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE last_event private.customer_discipline_events; previous private.customer_discipline_events;
 point timestamptz; active boolean; sources jsonb; entries jsonb; label text;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM _actor OR NOT coalesce(private.has_role(auth.uid(),'admin'),false)
 THEN RAISE EXCEPTION 'AUTH' USING ERRCODE='42501'; END IF;
 IF _customer IS NULL OR _action IS NULL OR _action NOT IN ('list','warn','suspend','lift') THEN RAISE EXCEPTION 'INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('instant:'||_customer,0));
 point:=clock_timestamp();
 SELECT * INTO last_event FROM private.customer_discipline_events WHERE customer=_customer ORDER BY revision DESC LIMIT 1;
 SELECT coalesce(jsonb_agg(jsonb_build_object('counselorId',b.counselor,'name',t.name,'channel',b.channel,
   'category',b.category,'note',b.note,'updatedAt',b.updated_at) ORDER BY b.updated_at DESC),'[]') INTO sources
 FROM private.review_blocks b JOIN public.tarotists t ON t.id=b.counselor WHERE b.customer=_customer;
 IF last_event.id IS NULL AND jsonb_array_length(sources)=0 THEN RAISE EXCEPTION 'CHANGED'; END IF;
 active:=coalesce(last_event.until_at>point,false);
 IF _action<>'list' THEN
   IF _actor=_customer OR _nonce IS NULL OR _reason IS NULL OR length(btrim(_reason)) NOT BETWEEN 5 AND 300
     OR length(regexp_replace(_reason,'[[:space:]]','','g'))<3
     OR (_action='suspend' AND (_days IS NULL OR _days NOT BETWEEN 1 AND 30))
     OR (_action<>'suspend' AND _days IS NOT NULL) THEN RAISE EXCEPTION 'INVALID'; END IF;
   SELECT * INTO previous FROM private.customer_discipline_events WHERE actor_id=_actor AND nonce=_nonce;
   IF FOUND THEN
     IF (previous.customer,previous.action,previous.reason,previous.days,previous.revision-1) IS DISTINCT FROM
        (_customer,_action,btrim(_reason),_days,_expected) THEN RAISE EXCEPTION 'CHANGED'; END IF;
   ELSE
     IF _expected IS DISTINCT FROM coalesce(last_event.revision,0) OR (_action='lift')<>active OR
        (_action<>'lift' AND jsonb_array_length(sources)=0) THEN RAISE EXCEPTION 'CHANGED'; END IF;
     INSERT INTO private.customer_discipline_events(customer,actor_id,nonce,revision,created_at,action,reason,days,until_at)
       VALUES(_customer,_actor,_nonce,_expected+1,point,_action,btrim(_reason),_days,point+_days*interval '24 hours')
       RETURNING * INTO last_event;
     PERFORM private.consult_notify(_customer,'customer-action:'||last_event.id,'/instant',
       CASE _action WHEN 'warn' THEN '실시간 상담 이용 경고' WHEN 'lift' THEN '실시간 신청 제한 해제' ELSE '신규 실시간 신청 제한' END,
       CASE WHEN _action='suspend' THEN to_char(last_event.until_at AT TIME ZONE 'Asia/Seoul','YYYY.MM.DD HH24:MI')||' (한국 시간)까지 · ' ELSE '' END
       ||last_event.reason);
   END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'action',action,'actorId',actor_id,'reason',reason,
    'createdAt',created_at,'until',until_at) ORDER BY revision DESC),'[]') INTO entries
 FROM (SELECT * FROM private.customer_discipline_events WHERE customer=_customer ORDER BY revision DESC LIMIT 100) d;
 SELECT coalesce(nullif(p.nickname,''),nullif(p.display_name,'')) INTO label FROM public.profiles p WHERE p.user_id=_customer;
 RETURN jsonb_build_object('actorId',_actor,'customerId',_customer,'label',coalesce(label,'고객'),
   'revision',coalesce(last_event.revision,0),'activeUntil',CASE WHEN last_event.until_at>point THEN last_event.until_at END,
   'events',entries,'sources',sources);
END $$;

-- Serialize new applications with a customer's sanction. Old requests (including
-- idempotent retries), consultation rooms, withdrawals and scheduled bookings stay accessible.
ALTER FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer) SET SCHEMA private;
ALTER FUNCTION private.instant_consult(uuid,text,uuid,uuid,uuid,integer) RENAME TO instant_consult_staff;
REVOKE ALL ON FUNCTION private.instant_consult_staff(uuid,text,uuid,uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.instant_consult(_actor uuid,_action text,_counselor uuid DEFAULT NULL,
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
 RETURN res;
END $$;
REVOKE ALL ON FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer),
 public.consult_directory(uuid,text,text,integer), public.customer_discipline(uuid,uuid,text,text,integer,integer,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.instant_consult(uuid,text,uuid,uuid,uuid,integer),
 public.consult_directory(uuid,text,text,integer), public.customer_discipline(uuid,uuid,text,text,integer,integer,uuid) TO authenticated;
COMMIT;
