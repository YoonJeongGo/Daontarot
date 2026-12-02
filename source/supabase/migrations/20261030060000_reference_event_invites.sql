-- Local invitation participation only. No signup/paid consultation attribution,
-- monetary rewards, coupons, point transfers or external delivery.
BEGIN;
CREATE TABLE private.event_invite_codes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid NOT NULL REFERENCES private.site_events(id),
 owner_id uuid NOT NULL REFERENCES auth.users(id),code text NOT NULL UNIQUE CHECK(code ~ '^[a-f0-9]{32}$'),
 state text NOT NULL DEFAULT 'active' CHECK(state IN('active','revoked')),revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),revoked_at timestamptz,
 UNIQUE(event_id,owner_id),UNIQUE(id,event_id)
);
CREATE TABLE private.event_invite_visits(
 id uuid PRIMARY KEY,code_id uuid NOT NULL REFERENCES private.event_invite_codes(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX event_invite_visits_window ON private.event_invite_visits(code_id,created_at);
CREATE TABLE private.event_invite_logins(
 code_id uuid NOT NULL REFERENCES private.event_invite_codes(id),actor_id uuid NOT NULL REFERENCES auth.users(id),
 visit_id uuid NOT NULL REFERENCES private.event_invite_visits(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(code_id,actor_id)
);
CREATE TABLE private.event_invite_participations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid NOT NULL REFERENCES private.site_events(id),
 code_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES auth.users(id),
 rule_version text NOT NULL CHECK(rule_version='event-invite-local-v1'),publication_revision integer NOT NULL CHECK(publication_revision>0),
 state text NOT NULL DEFAULT 'joined' CHECK(state IN('joined','cancelled')),revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),qualified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 cancelled_at timestamptz,UNIQUE(event_id,actor_id),FOREIGN KEY(code_id,event_id) REFERENCES private.event_invite_codes(id,event_id)
);
CREATE TABLE private.event_invite_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,event_id uuid NOT NULL REFERENCES private.site_events(id),
 code_id uuid NOT NULL REFERENCES private.event_invite_codes(id),participation_id uuid REFERENCES private.event_invite_participations(id),
 actor_id uuid REFERENCES auth.users(id),action text NOT NULL CHECK(action IN('issued','visited','login_observed','joined','qualified','cancelled','revoked')),
 reason text NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 1 AND 240),rule_version text NOT NULL DEFAULT 'event-invite-local-v1' CHECK(rule_version='event-invite-local-v1'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX event_invite_audit_event ON private.event_invite_audit(event_id,id);
ALTER TABLE private.event_invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.event_invite_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.event_invite_logins ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.event_invite_participations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.event_invite_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.event_invite_codes,private.event_invite_visits,private.event_invite_logins,private.event_invite_participations,private.event_invite_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.event_invite_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.event_invite_customer() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();
BEGIN
 IF EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=actor) OR EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor) THEN RAISE EXCEPTION 'INVITE_CUSTOMER_REQUIRED';END IF;
 RETURN actor;
END $$;
CREATE FUNCTION private.event_invite_rule() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('version','event-invite-local-v1','trialOnly',true,'rewardAmount',0,
 'qualification','explicit-participation','cancellation','terminal','attribution','first-explicit-participation');
$$;
-- All mutation paths lock the same event row as site_event_publish. The clock is
-- read only after lock acquisition; waiting across the deadline cannot admit a join.
CREATE FUNCTION private.event_invite_active(_event_id uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e private.site_events;r private.site_event_revisions;instant timestamptz;
BEGIN
 SELECT * INTO e FROM private.site_events WHERE id=_event_id FOR UPDATE;
 IF e.id IS NULL OR e.published_revision IS NULL THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 SELECT * INTO r FROM private.site_event_revisions WHERE event_id=e.id AND revision=e.published_revision;
 instant:=clock_timestamp();
 IF instant<r.starts_at OR instant>=r.ends_at OR NOT r.trial_only THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 RETURN e.publication_revision;
END $$;
CREATE FUNCTION private.event_invite_code_json(c private.event_invite_codes) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',c.id,'code',c.code,'state',c.state,'revision',c.revision,'createdAt',c.created_at,'revokedAt',c.revoked_at,
 'visits',(SELECT count(*) FROM private.event_invite_visits WHERE code_id=c.id),
 'logins',(SELECT count(*) FROM private.event_invite_logins WHERE code_id=c.id),
 'joined',(SELECT count(*) FROM private.event_invite_participations WHERE code_id=c.id),
 'qualified',(SELECT count(*) FROM private.event_invite_participations WHERE code_id=c.id AND state='joined'),
 'cancelled',(SELECT count(*) FROM private.event_invite_participations WHERE code_id=c.id AND state='cancelled'));
$$;
CREATE FUNCTION private.event_invite_participation_json(p private.event_invite_participations) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'state',p.state,'revision',p.revision,'joinedAt',p.joined_at,'qualifiedAt',p.qualified_at,'cancelledAt',p.cancelled_at,'ruleVersion',p.rule_version);
$$;
CREATE FUNCTION public.event_invite_dashboard(_event_id uuid,_code text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.event_invite_customer();e private.site_events;r private.site_event_revisions;c private.event_invite_codes;p private.event_invite_participations;incoming private.event_invite_codes;available boolean;
BEGIN
 IF _event_id IS NULL OR (_code IS NOT NULL AND _code !~ '^[a-f0-9]{32}$') THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 SELECT * INTO e FROM private.site_events WHERE id=_event_id;
 IF e.id IS NULL THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 SELECT * INTO r FROM private.site_event_revisions WHERE event_id=e.id AND revision=e.published_revision;
 available:=r.event_id IS NOT NULL AND statement_timestamp()>=r.starts_at AND statement_timestamp()<r.ends_at;
 SELECT * INTO c FROM private.event_invite_codes WHERE event_id=e.id AND owner_id=actor;
 SELECT * INTO p FROM private.event_invite_participations WHERE event_id=e.id AND actor_id=actor;
 IF NOT available AND c.id IS NULL AND p.id IS NULL AND e.published_revision IS NULL THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 SELECT * INTO incoming FROM private.event_invite_codes WHERE event_id=e.id AND code=_code;
 RETURN jsonb_build_object('rule',private.event_invite_rule(),'eventAvailable',coalesce(available,false),'publicationRevision',e.publication_revision,
 'ownCode',CASE WHEN c.id IS NOT NULL THEN private.event_invite_code_json(c) ELSE NULL END,
 'participation',CASE WHEN p.id IS NOT NULL THEN private.event_invite_participation_json(p) ELSE NULL END,
 'incoming',CASE WHEN _code IS NULL THEN NULL ELSE jsonb_build_object('available',coalesce(available AND incoming.state='active' AND incoming.owner_id<>actor,false),
 'self',coalesce(incoming.owner_id=actor,false),'loginObserved',EXISTS(SELECT 1 FROM private.event_invite_logins WHERE code_id=incoming.id AND actor_id=actor)) END,
 'history',(SELECT coalesce(jsonb_agg(jsonb_build_object('action',a.action,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.id DESC),'[]') FROM private.event_invite_audit a WHERE a.event_id=e.id AND (a.actor_id=actor OR a.participation_id=p.id OR (a.code_id=c.id AND a.action='revoked')) AND a.action<>'visited'),
 'serverNow',statement_timestamp());
END $$;
CREATE FUNCTION public.event_invite_issue(_event_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.event_invite_customer();payload jsonb:=jsonb_build_array(_event_id);cached jsonb;c private.event_invite_codes;attempt integer;
BEGIN
 IF _event_id IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'event_invite_issue',payload);
 IF cached IS NOT NULL THEN RETURN public.event_invite_dashboard(_event_id);END IF;
 PERFORM private.event_invite_active(_event_id);
 SELECT * INTO c FROM private.event_invite_codes WHERE event_id=_event_id AND owner_id=actor;
 IF c.id IS NULL THEN
  FOR attempt IN 1..5 LOOP
   BEGIN
    INSERT INTO private.event_invite_codes(event_id,owner_id,code) VALUES(_event_id,actor,replace(gen_random_uuid()::text,'-','')) RETURNING * INTO c;
    EXIT;
   EXCEPTION WHEN unique_violation THEN IF attempt=5 THEN RAISE EXCEPTION 'INVITE_CODE_UNAVAILABLE';END IF;
   END;
  END LOOP;
  INSERT INTO private.event_invite_audit(event_id,code_id,actor_id,action,reason) VALUES(_event_id,c.id,actor,'issued','본인 초대 코드 발급');
 END IF;
 PERFORM private.support_finish_request(_request_id,'event_invite_issue',payload,jsonb_build_object('id',c.id));
 RETURN public.event_invite_dashboard(_event_id);
END $$;
CREATE FUNCTION public.event_invite_visit(_event_id uuid,_code text,_visit_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c private.event_invite_codes;v private.event_invite_visits;revision integer;total integer;
BEGIN
 IF _event_id IS NULL OR _visit_id IS NULL OR _code IS NULL OR _code !~ '^[a-f0-9]{32}$' THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 revision:=private.event_invite_active(_event_id);
 SELECT * INTO c FROM private.event_invite_codes WHERE event_id=_event_id AND code=_code FOR UPDATE;
 IF c.id IS NULL OR c.state<>'active' THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 SELECT * INTO v FROM private.event_invite_visits WHERE id=_visit_id;
 IF v.id IS NOT NULL AND v.code_id<>c.id THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 IF v.id IS NULL THEN
  SELECT count(*) INTO total FROM private.event_invite_visits visited JOIN private.event_invite_codes x ON x.id=visited.code_id WHERE x.event_id=_event_id AND visited.created_at>clock_timestamp()-interval '1 hour';
  IF total>=500 THEN RAISE EXCEPTION 'INVITE_VISIT_LIMIT';END IF;
  INSERT INTO private.event_invite_visits(id,code_id) VALUES(_visit_id,c.id);
  INSERT INTO private.event_invite_audit(event_id,code_id,action,reason) VALUES(_event_id,c.id,'visited','초대 주소 방문');
 END IF;
 RETURN jsonb_build_object('available',true,'rule',private.event_invite_rule(),'publicationRevision',revision);
END $$;
CREATE FUNCTION public.event_invite_observe_login(_event_id uuid,_code text,_visit_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.event_invite_customer();c private.event_invite_codes;payload jsonb:=jsonb_build_array(_event_id,_code,_visit_id);cached jsonb;changed integer;
BEGIN
 IF _event_id IS NULL OR _visit_id IS NULL OR _code IS NULL OR _code !~ '^[a-f0-9]{32}$' THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'event_invite_login',payload);
 IF cached IS NOT NULL THEN RETURN public.event_invite_dashboard(_event_id,_code);END IF;
 PERFORM private.event_invite_active(_event_id);
 SELECT * INTO c FROM private.event_invite_codes WHERE event_id=_event_id AND code=_code FOR UPDATE;
 IF c.id IS NULL OR c.state<>'active' THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 IF c.owner_id=actor THEN RAISE EXCEPTION 'INVITE_SELF';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.event_invite_visits WHERE id=_visit_id AND code_id=c.id) THEN RAISE EXCEPTION 'INVITE_VISIT_REQUIRED';END IF;
 INSERT INTO private.event_invite_logins(code_id,actor_id,visit_id) VALUES(c.id,actor,_visit_id) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed=1 THEN INSERT INTO private.event_invite_audit(event_id,code_id,actor_id,action,reason) VALUES(_event_id,c.id,actor,'login_observed','초대 주소에서 로그인 확인');END IF;
 PERFORM private.support_finish_request(_request_id,'event_invite_login',payload,jsonb_build_object('observed',true));
 RETURN public.event_invite_dashboard(_event_id,_code);
END $$;
CREATE FUNCTION public.event_invite_join(_event_id uuid,_code text,_rule_version text,_publication_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.event_invite_customer();c private.event_invite_codes;p private.event_invite_participations;revision integer;payload jsonb:=jsonb_build_array(_event_id,_code,_rule_version,_publication_revision);cached jsonb;
BEGIN
 IF _event_id IS NULL OR _code IS NULL OR _code !~ '^[a-f0-9]{32}$' OR _rule_version IS DISTINCT FROM 'event-invite-local-v1' OR _publication_revision IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'event_invite_join',payload);
 IF cached IS NOT NULL THEN RETURN public.event_invite_dashboard(_event_id,_code);END IF;
 revision:=private.event_invite_active(_event_id);
 SELECT * INTO c FROM private.event_invite_codes WHERE event_id=_event_id AND code=_code FOR UPDATE;
 IF c.id IS NULL OR c.state<>'active' THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE';END IF;
 IF c.owner_id=actor THEN RAISE EXCEPTION 'INVITE_SELF';END IF;
 IF revision<>_publication_revision THEN RAISE EXCEPTION 'INVITE_TERMS_CHANGED';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.event_invite_logins WHERE code_id=c.id AND actor_id=actor) THEN RAISE EXCEPTION 'INVITE_LOGIN_REQUIRED';END IF;
 SELECT * INTO p FROM private.event_invite_participations WHERE event_id=_event_id AND actor_id=actor FOR UPDATE;
 IF p.id IS NOT NULL THEN
  IF p.code_id<>c.id THEN RAISE EXCEPTION 'INVITE_ALREADY_ATTRIBUTED';END IF;
  IF p.state='cancelled' THEN RAISE EXCEPTION 'INVITE_CANCELLED';END IF;
 ELSE
  INSERT INTO private.event_invite_participations(event_id,code_id,actor_id,rule_version,publication_revision) VALUES(_event_id,c.id,actor,_rule_version,revision) RETURNING * INTO p;
  INSERT INTO private.event_invite_audit(event_id,code_id,participation_id,actor_id,action,reason) VALUES
   (_event_id,c.id,p.id,actor,'joined','참여 조건 확인 후 참여'),(_event_id,c.id,p.id,actor,'qualified','시험 규칙의 명시적 참여 조건 충족');
 END IF;
 PERFORM private.support_finish_request(_request_id,'event_invite_join',payload,jsonb_build_object('id',p.id));
 RETURN public.event_invite_dashboard(_event_id,_code);
END $$;
CREATE FUNCTION public.event_invite_cancel(_id uuid,_expected_revision integer,_reason text,_request_id uuid,_admin boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;p private.event_invite_participations;payload jsonb:=jsonb_build_array(_id,_expected_revision,btrim(_reason),_admin);cached jsonb;
BEGIN
 IF _admin IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 actor:=CASE WHEN _admin THEN private.support_require_admin() ELSE private.event_invite_customer() END;
 IF _id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 240 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'event_invite_cancel',payload);
 SELECT * INTO p FROM private.event_invite_participations WHERE id=_id AND (_admin OR actor_id=actor);
 IF p.id IS NULL THEN RAISE EXCEPTION 'INVITE_NOT_FOUND';END IF;
 IF cached IS NOT NULL THEN RETURN private.event_invite_participation_json(p);END IF;
 PERFORM 1 FROM private.site_events WHERE id=p.event_id FOR UPDATE;
 SELECT * INTO p FROM private.event_invite_participations WHERE id=_id FOR UPDATE;
 IF p.revision<>_expected_revision THEN RAISE EXCEPTION 'INVITE_CONFLICT';END IF;
 IF p.state='joined' THEN
  UPDATE private.event_invite_participations SET state='cancelled',revision=revision+1,cancelled_at=clock_timestamp() WHERE id=p.id RETURNING * INTO p;
  INSERT INTO private.event_invite_audit(event_id,code_id,participation_id,actor_id,action,reason) VALUES(p.event_id,p.code_id,p.id,actor,'cancelled',btrim(_reason));
 END IF;
 PERFORM private.support_finish_request(_request_id,'event_invite_cancel',payload,jsonb_build_object('id',p.id));
 RETURN private.event_invite_participation_json(p);
END $$;
CREATE FUNCTION public.event_invite_revoke(_id uuid,_expected_revision integer,_reason text,_request_id uuid,_admin boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;c private.event_invite_codes;payload jsonb:=jsonb_build_array(_id,_expected_revision,btrim(_reason),_admin);cached jsonb;
BEGIN
 IF _admin IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 actor:=CASE WHEN _admin THEN private.support_require_admin() ELSE private.event_invite_customer() END;
 IF _id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 240 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'event_invite_revoke',payload);
 SELECT * INTO c FROM private.event_invite_codes WHERE id=_id AND (_admin OR owner_id=actor);
 IF c.id IS NULL THEN RAISE EXCEPTION 'INVITE_NOT_FOUND';END IF;
 IF cached IS NOT NULL THEN RETURN private.event_invite_code_json(c);END IF;
 PERFORM 1 FROM private.site_events WHERE id=c.event_id FOR UPDATE;
 SELECT * INTO c FROM private.event_invite_codes WHERE id=_id FOR UPDATE;
 IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'INVITE_CONFLICT';END IF;
 IF c.state='active' THEN
  UPDATE private.event_invite_codes SET state='revoked',revision=revision+1,revoked_at=clock_timestamp() WHERE id=c.id RETURNING * INTO c;
  INSERT INTO private.event_invite_audit(event_id,code_id,actor_id,action,reason) VALUES(c.event_id,c.id,actor,'revoked',btrim(_reason));
 END IF;
 PERFORM private.support_finish_request(_request_id,'event_invite_revoke',payload,jsonb_build_object('id',c.id));
 RETURN private.event_invite_code_json(c);
END $$;
CREATE FUNCTION public.event_invite_admin(_event_id uuid,_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE codes jsonb;participants jsonb;history jsonb;total integer;page_no integer;
BEGIN
 PERFORM private.support_require_admin();
 IF _event_id IS NULL OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'INVITE_INVALID';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.site_events WHERE id=_event_id) THEN RAISE EXCEPTION 'INVITE_NOT_FOUND';END IF;
 SELECT greatest((SELECT count(*) FROM private.event_invite_codes WHERE event_id=_event_id),(SELECT count(*) FROM private.event_invite_participations WHERE event_id=_event_id)) INTO total;
 page_no:=least(_page,greatest(1,(total+19)/20));
 SELECT coalesce(jsonb_agg(item ORDER BY created_at DESC,id),'[]') INTO codes FROM (SELECT c.id,c.created_at,private.event_invite_code_json(c)||jsonb_build_object('ownerId',c.owner_id) item FROM private.event_invite_codes c WHERE event_id=_event_id ORDER BY c.created_at DESC,c.id LIMIT 20 OFFSET (page_no-1)*20)t;
 SELECT coalesce(jsonb_agg(item ORDER BY joined_at DESC,id),'[]') INTO participants FROM (SELECT p.id,p.joined_at,private.event_invite_participation_json(p)||jsonb_build_object('participantId',p.actor_id,'codeId',p.code_id) item FROM private.event_invite_participations p WHERE event_id=_event_id ORDER BY p.joined_at DESC,p.id LIMIT 20 OFFSET (page_no-1)*20)t;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'action',action,'codeId',code_id,'participationId',participation_id,'actorId',actor_id,'reason',reason,'createdAt',created_at) ORDER BY id DESC),'[]') INTO history FROM (SELECT * FROM private.event_invite_audit WHERE event_id=_event_id ORDER BY id DESC LIMIT 100)a;
 RETURN jsonb_build_object('rule',private.event_invite_rule(),'codes',codes,'participants',participants,'history',history,'total',total,'page',page_no,'size',20,'historyLimit',100,'serverNow',statement_timestamp());
END $$;
REVOKE ALL ON FUNCTION private.event_invite_customer(),private.event_invite_rule(),private.event_invite_active(uuid),private.event_invite_code_json(private.event_invite_codes),private.event_invite_participation_json(private.event_invite_participations) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.event_invite_dashboard(uuid,text),public.event_invite_issue(uuid,uuid),public.event_invite_visit(uuid,text,uuid),public.event_invite_observe_login(uuid,text,uuid,uuid),public.event_invite_join(uuid,text,text,integer,uuid),public.event_invite_cancel(uuid,integer,text,uuid,boolean),public.event_invite_revoke(uuid,integer,text,uuid,boolean),public.event_invite_admin(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.event_invite_visit(uuid,text,uuid) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_invite_dashboard(uuid,text),public.event_invite_issue(uuid,uuid),public.event_invite_observe_login(uuid,text,uuid,uuid),public.event_invite_join(uuid,text,text,integer,uuid),public.event_invite_cancel(uuid,integer,text,uuid,boolean),public.event_invite_revoke(uuid,integer,text,uuid,boolean),public.event_invite_admin(uuid,integer) TO authenticated;
COMMIT;
