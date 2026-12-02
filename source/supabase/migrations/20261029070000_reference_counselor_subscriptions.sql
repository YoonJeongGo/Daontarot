-- 137. Explicit internal subscriptions, actual vacation windows, trial-only flash alerts.
-- No external transport, sales activation, balance, existing schedule or booking writes.
BEGIN;
CREATE TABLE private.counselor_alert_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 kind text NOT NULL CHECK(kind IN('return','flash_trial')),title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 80),
 starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL,is_test boolean NOT NULL DEFAULT true,
 published boolean NOT NULL DEFAULT false,revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 published_at timestamptz,dispatched_at timestamptz,created_by uuid NOT NULL REFERENCES auth.users(id),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(ends_at>starts_at AND ends_at<=starts_at+interval '90 days'),CHECK(kind<>'flash_trial' OR is_test)
);
CREATE INDEX counselor_alert_due ON private.counselor_alert_events(ends_at) WHERE published AND dispatched_at IS NULL;
CREATE TABLE private.counselor_subscriptions (
 owner_id uuid NOT NULL REFERENCES auth.users(id),counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 kind text NOT NULL CHECK(kind IN('return','flash_trial')),active boolean NOT NULL,
 revision integer NOT NULL DEFAULT 1,active_since timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,counselor_id,kind)
);
CREATE TABLE private.counselor_alert_requests (
 actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,payload jsonb NOT NULL,response jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE private.counselor_alert_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,event_id uuid NOT NULL REFERENCES private.counselor_alert_events(id),
 actor_id uuid REFERENCES auth.users(id),action text NOT NULL CHECK(action IN('create','edit','publish','withdraw','dispatch')),
 revision integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.counselor_alert_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),started_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,
 execution_role text NOT NULL,processed integer NOT NULL DEFAULT 0,delivered integer NOT NULL DEFAULT 0,failed integer NOT NULL DEFAULT 0,last_error_code text
);
CREATE TABLE private.counselor_alert_deliveries (
 event_id uuid NOT NULL REFERENCES private.counselor_alert_events(id),owner_id uuid NOT NULL REFERENCES auth.users(id),
 notification_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(event_id,owner_id)
);
ALTER TABLE private.counselor_alert_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_alert_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_alert_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_alert_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_alert_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_alert_events,private.counselor_subscriptions,private.counselor_alert_requests,
 private.counselor_alert_audit,private.counselor_alert_runs,private.counselor_alert_deliveries FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.counselor_alert_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

-- The entire preceding canonical rule is preserved, with ONE additional vacation overlap guard.
CREATE OR REPLACE FUNCTION private.booking_window_is_open(_tarotist_id uuid,_date date,_time time,_duration integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT _duration BETWEEN 30 AND 240 AND _duration % 30=0
 AND EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=_tarotist_id AND t.is_active)
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
   AND e.schedule_date=_date AND e.is_active AND e.kind='closed')
 AND CASE WHEN EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
   AND e.schedule_date=_date AND e.is_active AND e.kind='override') THEN
   EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
     AND e.schedule_date=_date AND e.is_active AND e.kind='override' AND _time>=e.start_time
     AND _date+_time+_duration*interval '1 minute'<=_date+e.end_time
     AND mod(extract(epoch FROM (_time-e.start_time))::integer,e.slot_duration_min*60)=0)
 ELSE EXISTS(SELECT 1 FROM public.tarotist_availability a WHERE a.tarotist_id=_tarotist_id
   AND a.is_active AND a.day_of_week=extract(dow FROM _date) AND _time>=a.start_time
   AND _date+_time+_duration*interval '1 minute'<=_date+a.end_time
   AND mod(extract(epoch FROM (_time-a.start_time))::integer,a.slot_duration_min*60)=0) END
 AND NOT EXISTS(SELECT 1 FROM public.tarotist_schedule_exceptions e WHERE e.tarotist_id=_tarotist_id
   AND e.schedule_date=_date AND e.is_active AND e.kind='blocked'
   AND tsrange(_date+e.start_time,_date+e.end_time,'[)') &&
       tsrange(_date+_time,_date+_time+_duration*interval '1 minute','[)'))
 AND NOT EXISTS(SELECT 1 FROM private.counselor_alert_events v WHERE v.counselor_id=_tarotist_id
   AND v.kind='return' AND v.published AND tstzrange(v.starts_at,v.ends_at,'[)') &&
       tstzrange((_date+_time) AT TIME ZONE 'Asia/Seoul',(_date+_time+_duration*interval '1 minute') AT TIME ZONE 'Asia/Seoul','[)'))
$$;
REVOKE ALL ON FUNCTION private.booking_window_is_open(uuid,date,time,integer) FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.notifications DROP CONSTRAINT notifications_internal_destination;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_internal_destination CHECK(destination IS NULL OR
 (event_key IS NOT NULL AND (destination IN('/counselor-apply','/counselor-profile') OR
 destination ~ '^/(news|questions|community/post|counselor-events)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')));

CREATE FUNCTION private.counselor_alert_json(_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
 SELECT jsonb_build_object('id',e.id,'counselorId',e.counselor_id,'counselorName',t.name,'kind',e.kind,'title',e.title,
  'startsAt',e.starts_at,'endsAt',e.ends_at,'isTest',e.is_test,'published',e.published,'revision',e.revision,
  'dispatchedAt',e.dispatched_at,'phase',CASE WHEN NOT e.published THEN 'unpublished' WHEN now()<e.starts_at THEN 'scheduled' WHEN now()<e.ends_at THEN 'active' ELSE 'ended' END)
 FROM private.counselor_alert_events e JOIN public.tarotists t ON t.id=e.counselor_id WHERE e.id=_id
$$;
REVOKE ALL ON FUNCTION private.counselor_alert_json(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.counselor_subscription_list(_counselor_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 IF _counselor_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'ALERT_UNAVAILABLE';END IF;
 SELECT jsonb_build_object('actorId',actor,'items',COALESCE(jsonb_agg(jsonb_build_object('counselorId',s.counselor_id,
 'counselorName',CASE WHEN t.is_active THEN t.name ELSE NULL END,'available',t.is_active,'kind',s.kind,'active',s.active,'revision',s.revision)
 ORDER BY s.updated_at DESC,s.counselor_id,s.kind),'[]')) INTO result
 FROM private.counselor_subscriptions s JOIN public.tarotists t ON t.id=s.counselor_id WHERE s.owner_id=actor AND (_counselor_id IS NULL OR s.counselor_id=_counselor_id);
 RETURN result||jsonb_build_object('events',COALESCE((SELECT jsonb_agg(private.counselor_alert_json(e.id) ORDER BY e.starts_at,e.id)
  FROM private.counselor_alert_events e JOIN public.tarotists t ON t.id=e.counselor_id
  WHERE _counselor_id IS NOT NULL AND e.counselor_id=_counselor_id AND e.published AND t.is_active AND e.ends_at>now()),'[]'));
END $$;
CREATE FUNCTION public.counselor_subscription_set(_counselor_id uuid,_kind text,_active boolean,_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();old private.counselor_subscriptions;prior private.counselor_alert_requests;p jsonb;result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 IF _counselor_id IS NULL OR _kind IS NULL OR _kind NOT IN('return','flash_trial') OR _active IS NULL OR _revision IS NULL OR _revision<0 OR _request_id IS NULL THEN RAISE EXCEPTION 'ALERT_INVALID';END IF;
 PERFORM private.lock_tarotist_booking_policy(_counselor_id);
 PERFORM 1 FROM public.tarotists WHERE id=_counselor_id FOR SHARE;
 PERFORM pg_advisory_xact_lock(hashtextextended('counselor-alert-request:'||actor::text,0));
 p:=jsonb_build_array('subscription',_counselor_id,_kind,_active,_revision);
 SELECT * INTO prior FROM private.counselor_alert_requests WHERE actor_id=actor AND request_id=_request_id;
 IF FOUND THEN
  IF prior.payload<>p THEN RAISE EXCEPTION 'ALERT_REQUEST_CONFLICT';END IF;
  SELECT * INTO old FROM private.counselor_subscriptions WHERE owner_id=actor AND counselor_id=_counselor_id AND kind=_kind;
  RETURN jsonb_build_object('actorId',actor,'counselorId',_counselor_id,'kind',_kind,'active',COALESCE(old.active,false),'revision',COALESCE(old.revision,0));
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND (is_active OR NOT _active)) THEN RAISE EXCEPTION 'ALERT_UNAVAILABLE';END IF;
 SELECT * INTO old FROM private.counselor_subscriptions WHERE owner_id=actor AND counselor_id=_counselor_id AND kind=_kind FOR UPDATE;
 IF COALESCE(old.revision,0)<>_revision THEN RAISE EXCEPTION 'ALERT_CONFLICT';END IF;
 IF _active AND NOT COALESCE(old.active,false) AND (SELECT count(*) FROM private.counselor_subscriptions WHERE owner_id=actor AND active)>=200 THEN RAISE EXCEPTION 'ALERT_LIMIT';END IF;
 INSERT INTO private.counselor_subscriptions(owner_id,counselor_id,kind,active) VALUES(actor,_counselor_id,_kind,_active)
 ON CONFLICT(owner_id,counselor_id,kind) DO UPDATE SET active=excluded.active,revision=counselor_subscriptions.revision+1,
 active_since=CASE WHEN excluded.active AND NOT counselor_subscriptions.active THEN now() ELSE counselor_subscriptions.active_since END,updated_at=now();
 result:=jsonb_build_object('actorId',actor,'counselorId',_counselor_id,'kind',_kind,'active',_active,'revision',COALESCE(old.revision,0)+1);
 INSERT INTO private.counselor_alert_requests VALUES(actor,_request_id,p,result,now());RETURN result;
END $$;
CREATE FUNCTION public.counselor_alert_management() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();isadmin boolean;result jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 isadmin:=private.has_role(actor,'admin');
 IF NOT isadmin AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor) THEN RAISE EXCEPTION 'ALERT_FORBIDDEN';END IF;
 SELECT jsonb_build_object('actorId',actor,'isAdmin',isadmin,'serverTime',now(),
 'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'active',is_active) ORDER BY name,id) FROM public.tarotists WHERE isadmin OR user_id=actor),'[]'),
 'items',COALESCE((SELECT jsonb_agg(private.counselor_alert_json(e.id) ORDER BY e.created_at DESC,e.id) FROM private.counselor_alert_events e JOIN public.tarotists t ON t.id=e.counselor_id WHERE isadmin OR t.user_id=actor),'[]'),
 'runs',CASE WHEN isadmin THEN COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM (SELECT id,started_at,finished_at,execution_role,processed,delivered,failed,last_error_code FROM private.counselor_alert_runs ORDER BY started_at DESC LIMIT 10) r),'[]') ELSE '[]'::jsonb END) INTO result;
 RETURN result;
END $$;
CREATE FUNCTION public.counselor_alert_save(_id uuid,_counselor_id uuid,_kind text,_title text,_starts_at timestamptz,_ends_at timestamptz,_is_test boolean,_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();old private.counselor_alert_events;prior private.counselor_alert_requests;p jsonb;result jsonb;eventid uuid;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 IF NOT private.can_manage_tarotist(_counselor_id) THEN RAISE EXCEPTION 'ALERT_FORBIDDEN';END IF;
 IF _kind IS NULL OR _kind NOT IN('return','flash_trial') OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 OR _starts_at IS NULL OR _ends_at IS NULL OR _ends_at<=_starts_at OR _ends_at>_starts_at+interval '90 days'
 OR _is_test IS NULL OR (_kind='flash_trial' AND NOT _is_test) OR _revision IS NULL OR _revision<0 OR _request_id IS NULL THEN RAISE EXCEPTION 'ALERT_INVALID';END IF;
 PERFORM private.lock_tarotist_booking_policy(_counselor_id);
 PERFORM 1 FROM public.tarotists WHERE id=_counselor_id FOR SHARE;
 IF NOT private.can_manage_tarotist(_counselor_id) THEN RAISE EXCEPTION 'ALERT_FORBIDDEN';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('counselor-alert-request:'||actor::text,0));
 p:=jsonb_build_array('save',_id,_counselor_id,_kind,btrim(_title),_starts_at,_ends_at,_is_test,_revision);
 SELECT * INTO prior FROM private.counselor_alert_requests WHERE actor_id=actor AND request_id=_request_id;
 IF FOUND THEN
  IF prior.payload<>p THEN RAISE EXCEPTION 'ALERT_REQUEST_CONFLICT';END IF;
  IF NOT EXISTS(SELECT 1 FROM private.counselor_alert_events WHERE id=(prior.response->>'id')::uuid AND counselor_id=_counselor_id) THEN RAISE EXCEPTION 'ALERT_UNAVAILABLE';END IF;
  RETURN private.counselor_alert_json((prior.response->>'id')::uuid);
 END IF;
 IF _starts_at<=now() OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_counselor_id AND is_active) THEN RAISE EXCEPTION 'ALERT_FUTURE_REQUIRED';END IF;
 IF _id IS NULL THEN
  IF _revision<>0 THEN RAISE EXCEPTION 'ALERT_CONFLICT';END IF;
  IF (SELECT count(*) FROM private.counselor_alert_events WHERE counselor_id=_counselor_id AND ends_at>now())>=30 THEN RAISE EXCEPTION 'ALERT_LIMIT';END IF;
  INSERT INTO private.counselor_alert_events(counselor_id,kind,title,starts_at,ends_at,is_test,created_by) VALUES(_counselor_id,_kind,btrim(_title),_starts_at,_ends_at,_is_test,actor) RETURNING id INTO eventid;
 ELSE
  SELECT * INTO old FROM private.counselor_alert_events WHERE id=_id AND counselor_id=_counselor_id FOR UPDATE;
  IF old.id IS NULL THEN RAISE EXCEPTION 'ALERT_UNAVAILABLE';END IF;
  IF old.revision<>_revision THEN RAISE EXCEPTION 'ALERT_CONFLICT';END IF;
  IF old.published OR old.dispatched_at IS NOT NULL THEN RAISE EXCEPTION 'ALERT_IMMUTABLE';END IF;
  UPDATE private.counselor_alert_events SET kind=_kind,title=btrim(_title),starts_at=_starts_at,ends_at=_ends_at,is_test=_is_test,revision=revision+1,updated_at=now() WHERE id=_id;eventid:=_id;
 END IF;
 result:=private.counselor_alert_json(eventid);
 INSERT INTO private.counselor_alert_audit(event_id,actor_id,action,revision) VALUES(eventid,actor,CASE WHEN _id IS NULL THEN 'create' ELSE 'edit' END,(result->>'revision')::int);
 INSERT INTO private.counselor_alert_requests VALUES(actor,_request_id,p,result,now());RETURN result;
END $$;
CREATE FUNCTION public.counselor_alert_publish(_id uuid,_publish boolean,_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE actor uuid:=auth.uid();old private.counselor_alert_events;prior private.counselor_alert_requests;p jsonb;result jsonb;cid uuid;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 SELECT counselor_id INTO cid FROM private.counselor_alert_events WHERE id=_id;
 IF cid IS NULL OR NOT private.can_manage_tarotist(cid) THEN RAISE EXCEPTION 'ALERT_FORBIDDEN';END IF;
 IF _publish IS NULL OR _revision IS NULL OR _revision<1 OR _request_id IS NULL THEN RAISE EXCEPTION 'ALERT_INVALID';END IF;
 PERFORM private.lock_tarotist_booking_policy(cid);
 PERFORM 1 FROM public.tarotists WHERE id=cid FOR SHARE;
 IF NOT private.can_manage_tarotist(cid) THEN RAISE EXCEPTION 'ALERT_FORBIDDEN';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('counselor-alert-request:'||actor::text,0));
 p:=jsonb_build_array('publish',_id,_publish,_revision);
 SELECT * INTO prior FROM private.counselor_alert_requests WHERE actor_id=actor AND request_id=_request_id;
 IF FOUND THEN IF prior.payload<>p THEN RAISE EXCEPTION 'ALERT_REQUEST_CONFLICT';END IF;RETURN private.counselor_alert_json(_id);END IF;
 SELECT * INTO old FROM private.counselor_alert_events WHERE id=_id FOR UPDATE;
 IF old.revision<>_revision THEN RAISE EXCEPTION 'ALERT_CONFLICT';END IF;
 IF _publish THEN
  IF old.dispatched_at IS NOT NULL OR old.starts_at<=now() OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=cid AND is_active) THEN RAISE EXCEPTION 'ALERT_FUTURE_REQUIRED';END IF;
  IF old.kind='return' THEN
   IF EXISTS(SELECT 1 FROM private.counselor_alert_events v WHERE v.id<>old.id AND v.counselor_id=cid AND v.kind='return' AND v.published AND tstzrange(v.starts_at,v.ends_at,'[)')&&tstzrange(old.starts_at,old.ends_at,'[)')) THEN RAISE EXCEPTION 'ALERT_VACATION_OVERLAP';END IF;
   IF EXISTS(SELECT 1 FROM public.bookings b WHERE b.tarotist_id=cid AND b.status IN('pending_payment','confirmed') AND (
    tstzrange((b.booking_date+b.booking_time) AT TIME ZONE 'Asia/Seoul',(b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul','[)')&&tstzrange(old.starts_at,old.ends_at,'[)')
    OR (b.reschedule_status='pending' AND b.pending_reschedule_date IS NOT NULL AND b.pending_reschedule_time IS NOT NULL AND
    tstzrange((b.pending_reschedule_date+b.pending_reschedule_time) AT TIME ZONE 'Asia/Seoul',(b.pending_reschedule_date+b.pending_reschedule_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul','[)')&&tstzrange(old.starts_at,old.ends_at,'[)')))) THEN RAISE EXCEPTION 'ALERT_BOOKING_CONFLICT';END IF;
  END IF;
 END IF;
 UPDATE private.counselor_alert_events SET published=_publish,revision=revision+1,published_at=CASE WHEN _publish THEN now() ELSE published_at END,updated_at=now() WHERE id=_id;
 result:=private.counselor_alert_json(_id);
 INSERT INTO private.counselor_alert_audit(event_id,actor_id,action,revision) VALUES(_id,actor,CASE WHEN _publish THEN 'publish' ELSE 'withdraw' END,(result->>'revision')::int);
 INSERT INTO private.counselor_alert_requests VALUES(actor,_request_id,p,result,now());RETURN result;
END $$;
CREATE FUNCTION public.counselor_alert_get(_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.counselor_alert_events e JOIN public.tarotists t ON t.id=e.counselor_id WHERE e.id=_id AND e.published AND t.is_active) THEN RAISE EXCEPTION 'ALERT_UNAVAILABLE';END IF;
 RETURN jsonb_build_object('actorId',auth.uid(),'event',private.counselor_alert_json(_id));
END $$;
CREATE FUNCTION public.counselor_alert_audit(_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ALERT_AUTH_REQUIRED';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.counselor_alert_events WHERE id=_id AND private.can_manage_tarotist(counselor_id)) THEN RAISE EXCEPTION 'ALERT_FORBIDDEN';END IF;
 RETURN jsonb_build_object('actorId',auth.uid(),'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('action',action,'revision',revision,'createdAt',created_at) ORDER BY id DESC) FROM private.counselor_alert_audit WHERE event_id=_id),'[]'));
END $$;

-- Only the SQL owner/scheduler may invoke dispatch. Authenticated callers cannot trigger it.
CREATE FUNCTION private.dispatch_counselor_alerts() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private,pg_temp AS $$
DECLARE runid uuid;candidate record;e private.counselor_alert_events;s record;nid uuid;done integer:=0;sent integer:=0;failures integer:=0;eventsent integer;failcode text;
BEGIN
 INSERT INTO private.counselor_alert_runs(execution_role) VALUES(session_user) RETURNING id INTO runid;
 FOR candidate IN SELECT id,counselor_id FROM private.counselor_alert_events WHERE published AND dispatched_at IS NULL AND ends_at<=now() ORDER BY ends_at,id LIMIT 100 LOOP
  BEGIN
   PERFORM private.lock_tarotist_booking_policy(candidate.counselor_id);
   PERFORM 1 FROM public.tarotists WHERE id=candidate.counselor_id FOR SHARE;
   SELECT * INTO e FROM private.counselor_alert_events WHERE id=candidate.id FOR UPDATE;
   IF NOT e.published OR e.dispatched_at IS NOT NULL OR e.ends_at>now() OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=e.counselor_id AND is_active) THEN CONTINUE;END IF;
   eventsent:=0;
   FOR s IN SELECT owner_id FROM private.counselor_subscriptions WHERE counselor_id=e.counselor_id AND kind=e.kind AND active AND active_since<=e.ends_at FOR UPDATE LOOP
    nid:=NULL;
    INSERT INTO public.notifications(user_id,title,body,type,event_key,destination)
    VALUES(s.owner_id,CASE WHEN e.kind='flash_trial' THEN '특가 알림 시험' WHEN e.is_test THEN '시험 휴가가 끝났어요' ELSE '선생님의 휴가가 끝났어요' END,
      CASE WHEN e.kind='flash_trial' THEN '시험 알림입니다. 실제 판매나 할인은 시작되지 않았어요.' ELSE '현재 예약 가능한 시간은 선생님 일정에서 확인해 주세요.' END,
      'counselor_alert','counselor-alert:'||e.id::text,'/counselor-events/'||e.id::text)
    ON CONFLICT(user_id,event_key) WHERE event_key IS NOT NULL DO NOTHING RETURNING id INTO nid;
    IF nid IS NOT NULL THEN INSERT INTO private.counselor_alert_deliveries(event_id,owner_id,notification_id) VALUES(e.id,s.owner_id,nid) ON CONFLICT DO NOTHING;eventsent:=eventsent+1;END IF;
   END LOOP;
   UPDATE private.counselor_alert_events SET dispatched_at=now() WHERE id=e.id;
   INSERT INTO private.counselor_alert_audit(event_id,action,revision) VALUES(e.id,'dispatch',e.revision);
   done:=done+1;sent:=sent+eventsent;
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS failcode=RETURNED_SQLSTATE;failures:=failures+1;
  END;
 END LOOP;
 UPDATE private.counselor_alert_runs SET finished_at=now(),processed=done,delivered=sent,failed=failures,last_error_code=failcode WHERE id=runid;
 RETURN jsonb_build_object('runId',runid,'processed',done,'delivered',sent,'failed',failures);
END $$;
REVOKE ALL ON FUNCTION private.dispatch_counselor_alerts() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.counselor_subscription_list(uuid),public.counselor_subscription_set(uuid,text,boolean,integer,uuid),public.counselor_alert_management(),
 public.counselor_alert_save(uuid,uuid,text,text,timestamptz,timestamptz,boolean,integer,uuid),public.counselor_alert_publish(uuid,boolean,integer,uuid),public.counselor_alert_get(uuid),public.counselor_alert_audit(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.counselor_subscription_list(uuid),public.counselor_subscription_set(uuid,text,boolean,integer,uuid),public.counselor_alert_management(),
 public.counselor_alert_save(uuid,uuid,text,text,timestamptz,timestamptz,boolean,integer,uuid),public.counselor_alert_publish(uuid,boolean,integer,uuid),public.counselor_alert_get(uuid),public.counselor_alert_audit(uuid) TO authenticated;
-- No extension installation or changes to other cron jobs. Registration is not execution proof.
DO $$ BEGIN
 IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
  PERFORM cron.schedule('daon-counselor-alerts-v1','* * * * *','SELECT private.dispatch_counselor_alerts();');
 END IF;
END $$;
COMMIT;
