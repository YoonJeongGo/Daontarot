-- NOT APPLIED TO HOSTED DATABASES. Requires booking integrity and payment sandbox
-- migrations. All data access below is caller-authorized; private tables have no
-- browser grants. Initial ranking/heartbeat settings are reviewable proposals.
BEGIN;
ALTER TABLE public.bookings ADD COLUMN completed_at timestamptz;
ALTER TABLE public.tarotists ADD COLUMN public_photo_url text;

CREATE TABLE private.community_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), version text NOT NULL,
 hot_days integer NOT NULL CHECK(hot_days BETWEEN 1 AND 30), hot_min_customers integer NOT NULL CHECK(hot_min_customers>0),
 hot_refresh_seconds integer NOT NULL CHECK(hot_refresh_seconds>=60), top_refresh_seconds integer NOT NULL CHECK(top_refresh_seconds>=300),
 top_prior_weight numeric NOT NULL CHECK(top_prior_weight>0), top_min_customers integer NOT NULL CHECK(top_min_customers>0),
 heartbeat_seconds integer NOT NULL CHECK(heartbeat_seconds>=30), presence_ttl_seconds integer NOT NULL CHECK(presence_ttl_seconds>=60)
);
INSERT INTO private.community_policy VALUES(true,'initial-review-required-v1',7,3,300,86400,10,5,60,180);
ALTER TABLE private.community_policy ADD COLUMN scheduler_registered boolean NOT NULL DEFAULT false;
CREATE TABLE private.consultation_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), booking_id uuid NOT NULL UNIQUE REFERENCES public.bookings(id),
 customer_id uuid NOT NULL REFERENCES auth.users(id), tarotist_id uuid NOT NULL REFERENCES public.tarotists(id),
 rating integer CHECK(rating BETWEEN 1 AND 5), body text CHECK(char_length(body)<=1000),
 completed_sort_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz, hidden_at timestamptz, hidden_reason text,
 reply text CHECK(char_length(reply)<=1000), replied_at timestamptz,
 CHECK((deleted_at IS NULL AND rating IS NOT NULL) OR (deleted_at IS NOT NULL AND rating IS NULL AND body IS NULL AND reply IS NULL))
);
CREATE INDEX ON private.consultation_reviews(tarotist_id,created_at DESC,id);
CREATE TABLE private.review_reports (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, review_id uuid NOT NULL REFERENCES private.consultation_reviews(id),
 reporter_id uuid NOT NULL REFERENCES auth.users(id), reason text NOT NULL CHECK(reason IN ('privacy','abuse','spam','other')),
 detail text NOT NULL CHECK(char_length(detail) BETWEEN 5 AND 500), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(review_id,reporter_id)
);
CREATE TABLE private.community_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, review_id uuid REFERENCES private.consultation_reviews(id),
 actor_id uuid, action text NOT NULL, reason text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.review_reply_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, review_id uuid NOT NULL REFERENCES private.consultation_reviews(id),
 actor_id uuid NOT NULL, body text NOT NULL CHECK(char_length(body)<=1000), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.tarotist_presence_sessions (
 session_id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), tarotist_id uuid NOT NULL REFERENCES public.tarotists(id),
 state text NOT NULL CHECK(state IN ('online','away')), heartbeat_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz
);
CREATE INDEX ON private.tarotist_presence_sessions(tarotist_id,heartbeat_at DESC) WHERE ended_at IS NULL;
CREATE TABLE private.community_rank_cache (
 kind text PRIMARY KEY CHECK(kind IN ('hot','top')), payload jsonb NOT NULL DEFAULT '[]', generated_at timestamptz,
 dirty boolean NOT NULL DEFAULT true, error_code text
);
INSERT INTO private.community_rank_cache(kind) VALUES ('hot'),('top');
REVOKE ALL ON private.community_policy,private.consultation_reviews,private.review_reports,private.community_audit,
 private.review_reply_history,private.tarotist_presence_sessions,private.community_rank_cache FROM PUBLIC,anon,authenticated,service_role;

-- Completed timestamps are observed once at the database. Historical completed
-- bookings remain NULL: their old update/booking timestamp is not HOT evidence.
CREATE FUNCTION private.guard_consultation_completion() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE ending timestamptz;
BEGIN
 IF TG_OP='UPDATE' AND NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
   RAISE EXCEPTION 'Completion time is server managed';
 END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.completed_at IS NOT NULL THEN RAISE EXCEPTION 'Completion time is server managed'; END IF;
   IF NEW.status='completed' THEN RAISE EXCEPTION 'A new booking cannot already be completed'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.status='completed' AND OLD.status<>'completed' THEN
   IF OLD.status<>'confirmed' THEN RAISE EXCEPTION 'Only a confirmed consultation can complete'; END IF;
   IF auth.uid() IS NULL OR NOT (private.has_role(auth.uid(),'admin') OR private.owns_tarotist(OLD.tarotist_id,auth.uid())) THEN
     RAISE EXCEPTION 'Only the assigned counselor or administrator can complete a consultation';
   END IF;
   ending := (OLD.booking_date+OLD.booking_time+OLD.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul';
   IF ending>statement_timestamp() THEN RAISE EXCEPTION 'Consultation end time has not passed'; END IF;
   NEW.completed_at:=COALESCE(OLD.completed_at,statement_timestamp());
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_consultation_completion() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER aa_guard_consultation_completion BEFORE INSERT OR UPDATE ON public.bookings
 FOR EACH ROW EXECUTE FUNCTION private.guard_consultation_completion();

CREATE FUNCTION public.complete_booking_consultation(_booking_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings;
BEGIN
 SELECT * INTO b FROM public.bookings WHERE id=_booking_id FOR UPDATE;
 IF auth.uid() IS NULL OR b.id IS NULL OR NOT(private.has_role(auth.uid(),'admin') OR private.owns_tarotist(b.tarotist_id,auth.uid())) THEN RAISE EXCEPTION 'Not permitted'; END IF;
 IF b.status='completed' THEN RETURN jsonb_build_object('bookingId',b.id,'status',b.status,'completedAt',b.completed_at); END IF;
 UPDATE public.bookings SET status='completed' WHERE id=b.id RETURNING * INTO b;
 RETURN jsonb_build_object('bookingId',b.id,'status',b.status,'completedAt',b.completed_at);
END $$;

CREATE FUNCTION private.invalidate_community_rankings() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN UPDATE private.community_rank_cache SET dirty=true; RETURN NULL; END $$;
REVOKE ALL ON FUNCTION private.invalidate_community_rankings() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER invalidate_reviews_rankings AFTER INSERT OR UPDATE OR DELETE ON private.consultation_reviews
 FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_community_rankings();
CREATE TRIGGER invalidate_booking_rankings AFTER UPDATE OF status,completed_at,payment_environment ON public.bookings
 FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_community_rankings();
CREATE TRIGGER invalidate_counselor_rankings AFTER UPDATE OF is_active ON public.tarotists
 FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_community_rankings();

CREATE FUNCTION private.review_eligible_booking(_booking_id uuid) RETURNS public.bookings LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings; counselor_user uuid;
BEGIN
 SELECT * INTO b FROM public.bookings WHERE id=_booking_id FOR UPDATE;
 SELECT user_id INTO counselor_user FROM public.tarotists WHERE id=b.tarotist_id;
 IF auth.uid() IS NULL OR b.id IS NULL OR b.user_id<>auth.uid() THEN RAISE EXCEPTION 'Only the booking owner may manage a review'; END IF;
 IF b.status<>'completed' OR b.payment_environment<>'live' OR counselor_user=b.user_id OR
   ((b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul')>statement_timestamp() THEN
   RAISE EXCEPTION 'Only a completed, elapsed, non-test consultation can be reviewed';
 END IF;
 RETURN b;
END $$;
REVOKE ALL ON FUNCTION private.review_eligible_booking(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.save_booking_review(_booking_id uuid,_rating integer,_body text DEFAULT '') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings; r private.consultation_reviews;
BEGIN
 IF _rating IS NULL OR _rating NOT BETWEEN 1 AND 5 OR _body IS NULL OR char_length(_body)>1000 THEN RAISE EXCEPTION 'Invalid review'; END IF;
 b:=private.review_eligible_booking(_booking_id);
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:review-user:'||auth.uid()::text,0));
 SELECT * INTO r FROM private.consultation_reviews WHERE booking_id=b.id FOR UPDATE;
 IF r.id IS NOT NULL AND r.deleted_at IS NULL AND r.rating=_rating AND r.body=btrim(_body) THEN
   RETURN jsonb_build_object('id',r.id,'bookingId',b.id,'rating',r.rating,'body',r.body,'hidden',r.hidden_at IS NOT NULL);
 END IF;
 IF (SELECT count(*) FROM private.community_audit WHERE actor_id=auth.uid() AND action='review_save' AND created_at>now()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'Review request limit exceeded'; END IF;
 INSERT INTO private.consultation_reviews(booking_id,customer_id,tarotist_id,rating,body,completed_sort_at)
 VALUES(b.id,b.user_id,b.tarotist_id,_rating,btrim(_body),b.completed_at)
 ON CONFLICT(booking_id) DO UPDATE SET rating=EXCLUDED.rating,body=EXCLUDED.body,deleted_at=NULL,updated_at=now()
 RETURNING * INTO r;
 -- A delete/recreate retains its slot, original order timestamp and moderation.
 INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_save');
 RETURN jsonb_build_object('id',r.id,'bookingId',b.id,'rating',r.rating,'body',r.body,'hidden',r.hidden_at IS NOT NULL);
END $$;

CREATE FUNCTION public.delete_booking_review(_booking_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews;
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=_booking_id AND user_id=auth.uid()) THEN RAISE EXCEPTION 'Not permitted'; END IF;
 SELECT * INTO r FROM private.consultation_reviews WHERE booking_id=_booking_id FOR UPDATE;
 IF r.id IS NULL OR r.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('deleted',true); END IF;
 UPDATE private.consultation_reviews SET rating=NULL,body=NULL,reply=NULL,replied_at=NULL,deleted_at=now(),updated_at=now() WHERE id=r.id;
 DELETE FROM private.review_reply_history WHERE review_id=r.id;
 INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_delete');
 RETURN jsonb_build_object('deleted',true);
END $$;

CREATE FUNCTION public.get_my_booking_review(_booking_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.bookings; r private.consultation_reviews;
BEGIN
 b:=private.review_eligible_booking(_booking_id);
 SELECT * INTO r FROM private.consultation_reviews WHERE booking_id=b.id;
 RETURN jsonb_build_object('bookingId',b.id,'review',CASE WHEN r.id IS NULL OR r.deleted_at IS NOT NULL THEN NULL ELSE
   jsonb_build_object('id',r.id,'rating',r.rating,'body',r.body,'hidden',r.hidden_at IS NOT NULL,'reply',r.reply) END);
END $$;

CREATE FUNCTION public.reply_to_consultation_review(_review_id uuid,_body text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Reply must be 1 to 1000 characters'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:review-reply:'||auth.uid()::text,0));
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id FOR UPDATE;
 IF auth.uid() IS NULL OR r.id IS NULL OR NOT private.owns_tarotist(r.tarotist_id,auth.uid()) OR r.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Not permitted'; END IF;
 IF r.reply IS DISTINCT FROM btrim(_body) THEN
   IF (SELECT count(*) FROM private.community_audit WHERE actor_id=auth.uid() AND action='review_reply' AND created_at>now()-interval '1 hour')>=60 THEN RAISE EXCEPTION 'Reply request limit exceeded'; END IF;
   UPDATE private.consultation_reviews SET reply=btrim(_body),replied_at=now() WHERE id=r.id;
   INSERT INTO private.review_reply_history(review_id,actor_id,body) VALUES(r.id,auth.uid(),btrim(_body));
   INSERT INTO private.community_audit(review_id,actor_id,action) VALUES(r.id,auth.uid(),'review_reply');
 END IF;
 RETURN jsonb_build_object('saved',true);
END $$;

CREATE FUNCTION public.report_consultation_review(_review_id uuid,_reason text,_detail text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews;
BEGIN
 IF auth.uid() IS NULL OR _reason IS NULL OR _reason NOT IN ('privacy','abuse','spam','other') OR _detail IS NULL OR char_length(btrim(_detail)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Invalid report'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:review-report:'||auth.uid()::text,0));
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id;
 IF r.id IS NULL OR r.deleted_at IS NOT NULL OR r.hidden_at IS NOT NULL OR r.customer_id=auth.uid() THEN RAISE EXCEPTION 'Report is not available'; END IF;
 IF EXISTS(SELECT 1 FROM private.review_reports WHERE review_id=r.id AND reporter_id=auth.uid()) THEN RETURN jsonb_build_object('received',true,'duplicate',true); END IF;
 IF (SELECT count(*) FROM private.review_reports WHERE reporter_id=auth.uid() AND created_at>now()-interval '24 hours')>=5 THEN RAISE EXCEPTION 'Daily report limit exceeded'; END IF;
 INSERT INTO private.review_reports(review_id,reporter_id,reason,detail) VALUES(r.id,auth.uid(),_reason,btrim(_detail));
 INSERT INTO private.community_audit(review_id,actor_id,action,reason) VALUES(r.id,auth.uid(),'review_report',_reason);
 RETURN jsonb_build_object('received',true,'duplicate',false);
END $$;

CREATE FUNCTION public.moderate_consultation_review(_review_id uuid,_hidden boolean,_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r private.consultation_reviews;
BEGIN
 IF auth.uid() IS NULL OR NOT private.has_role(auth.uid(),'admin') OR _hidden IS NULL OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Administrator and explicit moderation reason required'; END IF;
 SELECT * INTO r FROM private.consultation_reviews WHERE id=_review_id FOR UPDATE;
 IF r.id IS NULL OR r.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Review unavailable'; END IF;
 IF (r.hidden_at IS NOT NULL)=_hidden THEN RETURN jsonb_build_object('hidden',_hidden); END IF;
 UPDATE private.consultation_reviews SET hidden_at=CASE WHEN _hidden THEN now() ELSE NULL END,
   hidden_reason=CASE WHEN _hidden THEN btrim(_reason) ELSE NULL END WHERE id=r.id;
 INSERT INTO private.community_audit(review_id,actor_id,action,reason) VALUES(r.id,auth.uid(),CASE WHEN _hidden THEN 'review_hide' ELSE 'review_restore' END,btrim(_reason));
 RETURN jsonb_build_object('hidden',_hidden);
END $$;

-- Public DTO deliberately excludes booking/customer IDs, contact data, exact
-- presence timestamps, report detail and moderation/reply audit history.
CREATE FUNCTION private.public_review_json(r private.consultation_reviews) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'publicAlias','상담고객 '||left(replace(r.id::text,'-',''),6),
   'rating',r.rating,'body',COALESCE(r.body,''),'createdAt',r.created_at,'reply',r.reply,'repliedAt',r.replied_at)
$$;
REVOKE ALL ON FUNCTION private.public_review_json(private.consultation_reviews) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.list_tarotist_reviews(_tarotist_id uuid,_sort text DEFAULT 'latest',_page integer DEFAULT 1,_size integer DEFAULT 10) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE items jsonb; stats jsonb; distribution jsonb;
BEGIN
 IF _sort IS NULL OR _sort NOT IN ('latest','highest','lowest') OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _size IS NULL OR _size NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Invalid page'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_tarotist_id AND is_active) THEN RAISE EXCEPTION 'Counselor unavailable'; END IF;
 SELECT jsonb_build_object('count',count(*),'averageRating',avg(r.rating)) INTO stats
 FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
 WHERE r.tarotist_id=_tarotist_id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live';
 SELECT jsonb_agg(jsonb_build_object('rating',n,'count',(SELECT count(*) FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
 WHERE r.tarotist_id=_tarotist_id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live' AND r.rating=n)) ORDER BY n) INTO distribution FROM generate_series(1,5) n;
 SELECT COALESCE(jsonb_agg(private.public_review_json(q.r) ORDER BY q.position),'[]') INTO items FROM (
   SELECT r,row_number() OVER(ORDER BY CASE WHEN _sort='highest' THEN r.rating END DESC, CASE WHEN _sort='lowest' THEN r.rating END ASC,r.created_at DESC,r.id DESC) position
   FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id
   WHERE r.tarotist_id=_tarotist_id AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live'
   ORDER BY CASE WHEN _sort='highest' THEN r.rating END DESC,CASE WHEN _sort='lowest' THEN r.rating END ASC,r.created_at DESC,r.id DESC LIMIT _size OFFSET (_page-1)*_size
 ) q;
 RETURN jsonb_build_object('items',items,'stats',stats,'distribution',distribution,'page',_page,'size',_size);
END $$;

CREATE FUNCTION public.list_counselor_reviews(_tarotist_id uuid,_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT private.owns_tarotist(_tarotist_id,auth.uid()) OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Not permitted'; END IF;
 SELECT COALESCE(jsonb_agg(private.public_review_json(q.r)||jsonb_build_object('hidden',q.hidden,'replyHistory',q.history) ORDER BY q.created DESC,q.id DESC),'[]') INTO items FROM (
  SELECT r,r.hidden_at IS NOT NULL hidden,r.created_at created,r.id,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('body',h.body,'createdAt',h.created_at) ORDER BY h.id DESC),'[]') FROM private.review_reply_history h WHERE h.review_id=r.id) history
  FROM private.consultation_reviews r WHERE r.tarotist_id=_tarotist_id AND r.deleted_at IS NULL ORDER BY r.created_at DESC,r.id DESC LIMIT 10 OFFSET (_page-1)*10
 ) q;
 RETURN jsonb_build_object('items',items,'count',(SELECT count(*) FROM private.consultation_reviews WHERE tarotist_id=_tarotist_id AND deleted_at IS NULL));
END $$;

CREATE FUNCTION public.list_review_moderation(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT(private.has_role(auth.uid(),'admin') OR private.has_role(auth.uid(),'ops_viewer')) OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Not permitted'; END IF;
 SELECT COALESCE(jsonb_agg(private.public_review_json(q.r)||jsonb_build_object('hidden',q.hidden,'hiddenReason',q.reason,'reports',q.reports,'audit',q.audit) ORDER BY q.created DESC,q.id DESC),'[]') INTO items FROM (
  SELECT r,r.hidden_at IS NOT NULL hidden,r.hidden_reason reason,r.created_at created,r.id,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('reason',p.reason,'detail',p.detail,'createdAt',p.created_at) ORDER BY p.id DESC),'[]') FROM private.review_reports p WHERE p.review_id=r.id) reports,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('action',a.action,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.id DESC),'[]') FROM private.community_audit a WHERE a.review_id=r.id) audit
  FROM private.consultation_reviews r WHERE r.deleted_at IS NULL AND (r.hidden_at IS NOT NULL OR EXISTS(SELECT 1 FROM private.review_reports p WHERE p.review_id=r.id))
  ORDER BY r.created_at DESC,r.id DESC LIMIT 10 OFFSET (_page-1)*10
 ) q;
 RETURN jsonb_build_object('items',items,'canModerate',private.has_role(auth.uid(),'admin'));
END $$;

CREATE FUNCTION public.get_my_community_context() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN auth.uid() IS NULL THEN NULL ELSE (SELECT jsonb_build_object('tarotistId',id,'name',name,'photoUrl',public_photo_url)
 FROM public.tarotists WHERE user_id=auth.uid() AND is_active ORDER BY id LIMIT 1) END
$$;
CREATE FUNCTION public.heartbeat_tarotist_presence(_session_id uuid,_tarotist_id uuid,_state text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s private.tarotist_presence_sessions; p private.community_policy;
BEGIN
 IF auth.uid() IS NULL OR _session_id IS NULL OR _state IS NULL OR _state NOT IN ('online','away') OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_tarotist_id AND user_id=auth.uid() AND is_active) THEN RAISE EXCEPTION 'Not permitted'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:presence:'||auth.uid()::text,0));
 SELECT * INTO p FROM private.community_policy WHERE singleton;
 SELECT * INTO s FROM private.tarotist_presence_sessions WHERE session_id=_session_id FOR UPDATE;
 IF s.session_id IS NOT NULL AND (s.user_id<>auth.uid() OR s.tarotist_id<>_tarotist_id OR s.ended_at IS NOT NULL) THEN RAISE EXCEPTION 'Presence session unavailable'; END IF;
 IF s.session_id IS NULL AND (SELECT count(*) FROM private.tarotist_presence_sessions WHERE user_id=auth.uid() AND ended_at IS NULL AND heartbeat_at>now()-make_interval(secs=>p.presence_ttl_seconds))>=12 THEN RAISE EXCEPTION 'Too many presence sessions'; END IF;
 -- Stale sessions are deleted only for this caller; this is ephemeral state,
 -- never consultation/customer history. Ended session IDs remain for a day.
 DELETE FROM private.tarotist_presence_sessions WHERE user_id=auth.uid() AND heartbeat_at<now()-interval '1 day';
 IF s.session_id IS NULL OR s.state<>_state OR s.heartbeat_at<=now()-interval '30 seconds' THEN
  INSERT INTO private.tarotist_presence_sessions(session_id,user_id,tarotist_id,state) VALUES(_session_id,auth.uid(),_tarotist_id,_state)
  ON CONFLICT(session_id) DO UPDATE SET state=EXCLUDED.state,heartbeat_at=now();
 END IF;
 RETURN jsonb_build_object('state',_state,'heartbeatSeconds',p.heartbeat_seconds,'expiresInSeconds',p.presence_ttl_seconds);
END $$;
CREATE FUNCTION public.end_tarotist_presence(_session_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE counselor uuid;
BEGIN
 IF auth.uid() IS NULL OR _session_id IS NULL THEN RAISE EXCEPTION 'Not permitted'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:presence:'||auth.uid()::text,0));
 SELECT id INTO counselor FROM public.tarotists WHERE user_id=auth.uid() ORDER BY id LIMIT 1;
 IF counselor IS NULL THEN RAISE EXCEPTION 'Not permitted'; END IF;
 -- End-before-first-heartbeat leaves a tombstone to reject an in-flight retry.
 INSERT INTO private.tarotist_presence_sessions(session_id,user_id,tarotist_id,state,ended_at)
 VALUES(_session_id,auth.uid(),counselor,'away',now()) ON CONFLICT(session_id) DO UPDATE
 SET ended_at=COALESCE(private.tarotist_presence_sessions.ended_at,now()) WHERE private.tarotist_presence_sessions.user_id=auth.uid();
 RETURN jsonb_build_object('ended',true);
END $$;
CREATE FUNCTION private.public_presence_state(_tarotist_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_tarotist_id AND is_active) THEN 'offline'
 WHEN EXISTS(SELECT 1 FROM private.tarotist_presence_sessions s,private.community_policy p WHERE s.tarotist_id=_tarotist_id AND s.ended_at IS NULL AND s.heartbeat_at>now()-make_interval(secs=>p.presence_ttl_seconds) AND s.state='online') THEN 'online'
 WHEN EXISTS(SELECT 1 FROM private.tarotist_presence_sessions s,private.community_policy p WHERE s.tarotist_id=_tarotist_id AND s.ended_at IS NULL AND s.heartbeat_at>now()-make_interval(secs=>p.presence_ttl_seconds)) THEN 'away'
 ELSE 'offline' END
$$;
REVOKE ALL ON FUNCTION private.public_presence_state(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.build_community_rankings(_kind text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH policy AS(SELECT * FROM private.community_policy WHERE singleton), valid AS(
   SELECT r.* FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id JOIN public.tarotists t ON t.id=r.tarotist_id
   WHERE r.deleted_at IS NULL AND r.hidden_at IS NULL AND b.payment_environment='live' AND t.is_active AND r.customer_id IS DISTINCT FROM t.user_id
 ), representative AS(
   -- Unknown historical completion times remain public reviews but cannot
   -- establish a trustworthy "latest completed consultation" representative.
   SELECT DISTINCT ON(customer_id,tarotist_id) * FROM valid WHERE completed_sort_at IS NOT NULL
   ORDER BY customer_id,tarotist_id,completed_sort_at DESC,booking_id DESC
 ), platform AS(SELECT avg(rating) c FROM representative), score AS(
   SELECT tarotist_id,count(*) v,avg(rating) r FROM representative GROUP BY tarotist_id
 ), aggregate_reviews AS(SELECT tarotist_id,count(*) n,avg(rating) average FROM valid GROUP BY tarotist_id), hot AS(
   SELECT b.tarotist_id,count(DISTINCT b.user_id) customers FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id CROSS JOIN policy p
   WHERE b.status='completed' AND b.payment_environment='live' AND b.completed_at IS NOT NULL
   AND b.completed_at>=now()-make_interval(days=>p.hot_days) AND b.completed_at<=now()
   AND (b.booking_date+b.booking_time+b.duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul'<=now()
   AND b.user_id IS DISTINCT FROM t.user_id AND t.is_active GROUP BY b.tarotist_id
 ), candidates AS(
   SELECT t.id,t.name,t.title,t.specialty,t.public_photo_url,COALESCE(a.n,0) review_count,a.average,
   COALESCE(s.v,0) v,CASE WHEN platform.c IS NULL THEN NULL ELSE (COALESCE(s.v,0)*COALESCE(s.r,0)+p.top_prior_weight*platform.c)/(COALESCE(s.v,0)+p.top_prior_weight) END adjusted,
   COALESCE(h.customers,0) hot_customers
   FROM public.tarotists t CROSS JOIN policy p CROSS JOIN platform LEFT JOIN score s ON s.tarotist_id=t.id
   LEFT JOIN aggregate_reviews a ON a.tarotist_id=t.id LEFT JOIN hot h ON h.tarotist_id=t.id
   WHERE t.is_active AND ((_kind='hot' AND COALESCE(h.customers,0)>=p.hot_min_customers) OR (_kind='top' AND s.v>=p.top_min_customers AND platform.c IS NOT NULL))
 ), ranked AS(
   SELECT *,row_number() OVER(ORDER BY CASE WHEN _kind='hot' THEN hot_customers END DESC,adjusted DESC NULLS LAST,CASE WHEN _kind='top' THEN v END DESC,id ASC) position FROM candidates
 ) SELECT COALESCE(jsonb_agg(jsonb_build_object('tarotistId',id,'name',name,'title',title,'specialty',specialty,'photoUrl',public_photo_url,
   'averageRating',average,'reviewCount',review_count,'rankingCustomers',v,'adjustedScore',adjusted,'hotCustomers',hot_customers,'rank',position) ORDER BY position),'[]') FROM ranked WHERE position<=10
$$;
REVOKE ALL ON FUNCTION private.build_community_rankings(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.get_tarotist_discovery() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p private.community_policy; c private.community_rank_cache; result jsonb:='{}'; refreshed jsonb; online jsonb; expiry integer;
BEGIN
 SELECT * INTO p FROM private.community_policy WHERE singleton;
 FOR c IN SELECT * FROM private.community_rank_cache ORDER BY kind LOOP
   expiry:=CASE WHEN c.kind='hot' THEN p.hot_refresh_seconds ELSE p.top_refresh_seconds END;
   IF (c.dirty OR c.generated_at IS NULL OR c.generated_at<=now()-make_interval(secs=>expiry)) AND pg_try_advisory_xact_lock(hashtextextended('daon:rank:'||c.kind,0)) THEN
     BEGIN
       refreshed:=private.build_community_rankings(c.kind);
       UPDATE private.community_rank_cache SET payload=refreshed,generated_at=now(),dirty=false,error_code=NULL WHERE kind=c.kind RETURNING * INTO c;
     EXCEPTION WHEN OTHERS THEN
       UPDATE private.community_rank_cache SET error_code='ranking_refresh_failed' WHERE kind=c.kind RETURNING * INTO c;
     END;
   END IF;
   -- Always filter active counselors at read time, even with an old snapshot.
   SELECT COALESCE(jsonb_agg(e.value||jsonb_build_object('presence',private.public_presence_state(t.id)) ORDER BY (e.value->>'rank')::integer),'[]') INTO refreshed
   FROM jsonb_array_elements(c.payload) e JOIN public.tarotists t ON t.id=(e.value->>'tarotistId')::uuid AND t.is_active;
   result:=result||jsonb_build_object(c.kind,jsonb_build_object('items',refreshed,'generatedAt',c.generated_at,'stale',c.dirty OR c.generated_at IS NULL OR c.generated_at<=now()-make_interval(secs=>expiry),'error',c.error_code));
 END LOOP;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('tarotistId',q.id,'name',q.name,'specialty',q.specialty,'photoUrl',q.public_photo_url,'presence',q.presence) ORDER BY q.name,q.id),'[]') INTO online
 FROM (SELECT t.*,private.public_presence_state(t.id) presence FROM public.tarotists t WHERE t.is_active) q WHERE q.presence IN ('online','away');
 RETURN result||jsonb_build_object('presence',online,'policy',jsonb_build_object('version',p.version,'hotDays',p.hot_days,'hotMinCustomers',p.hot_min_customers,
 'hotRefreshSeconds',p.hot_refresh_seconds,'topRefreshSeconds',p.top_refresh_seconds,'priorWeight',p.top_prior_weight,'topMinCustomers',p.top_min_customers,
 'refreshMode',CASE WHEN p.scheduler_registered THEN 'scheduled-and-on-read' ELSE 'on-read' END));
END $$;

-- Pin every new public function's grant; no service-role shortcut is supplied.
REVOKE ALL ON FUNCTION public.complete_booking_consultation(uuid),public.save_booking_review(uuid,integer,text),public.delete_booking_review(uuid),
 public.get_my_booking_review(uuid),public.reply_to_consultation_review(uuid,text),public.report_consultation_review(uuid,text,text),
 public.moderate_consultation_review(uuid,boolean,text),public.list_counselor_reviews(uuid,integer),public.list_review_moderation(integer),
 public.get_my_community_context(),public.heartbeat_tarotist_presence(uuid,uuid,text),public.end_tarotist_presence(uuid),
 public.list_tarotist_reviews(uuid,text,integer,integer),public.get_tarotist_discovery() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.complete_booking_consultation(uuid),public.save_booking_review(uuid,integer,text),public.delete_booking_review(uuid),
 public.get_my_booking_review(uuid),public.reply_to_consultation_review(uuid,text),public.report_consultation_review(uuid,text,text),
 public.moderate_consultation_review(uuid,boolean,text),public.list_counselor_reviews(uuid,integer),public.list_review_moderation(integer),
 public.get_my_community_context(),public.heartbeat_tarotist_presence(uuid,uuid,text),public.end_tarotist_presence(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_tarotist_reviews(uuid,text,integer,integer),public.get_tarotist_discovery() TO anon,authenticated;

-- No extension installation or external call. Where the platform already has
-- pg_cron, warm HOT every five minutes; TOP uses its own daily TTL. Reviews
-- invalidate both immediately and the next read refreshes them. Without cron,
-- the same TTL is enforced on reads and the API reports that limitation.
DO $$ BEGIN
 IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
  PERFORM cron.schedule('daon-community-rankings-v1','*/5 * * * *','SELECT public.get_tarotist_discovery();');
  UPDATE private.community_policy SET scheduler_registered=true;
 END IF;
END $$;
COMMIT;
