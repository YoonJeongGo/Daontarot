-- 138. Designated counselor question requests using isolated synthetic entitlements.
-- No sale, money, payment/refund, public recruitment or external delivery is implemented.
-- Existing free Q&A tables/functions remain untouched. Enablement and participants are owner-private setup.
BEGIN;
CREATE TABLE private.question_workflow_settings(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),allow_test boolean NOT NULL DEFAULT false);
INSERT INTO private.question_workflow_settings(singleton) VALUES(true);
CREATE TABLE private.question_workflow_participants(
 user_id uuid PRIMARY KEY REFERENCES auth.users(id),alias text NOT NULL CHECK(char_length(btrim(alias)) BETWEEN 1 AND 60),
 kind text NOT NULL CHECK(kind IN('customer','counselor')),active boolean NOT NULL DEFAULT true
);
CREATE TABLE private.question_workflow_policies(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),version bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 80),deadline_minutes integer NOT NULL CHECK(deadline_minutes BETWEEN 1 AND 10080),
 created_by uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.question_workflow_tickets(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id),policy_id uuid NOT NULL REFERENCES private.question_workflow_policies(id),
 state text NOT NULL DEFAULT 'available' CHECK(state IN('available','held','consumed')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),issued_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.question_workflows(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),counselor_user_id uuid NOT NULL REFERENCES auth.users(id),
 ticket_id uuid NOT NULL REFERENCES private.question_workflow_tickets(id),policy_id uuid NOT NULL REFERENCES private.question_workflow_policies(id),
 title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 120),body text NOT NULL CHECK(char_length(btrim(body)) BETWEEN 1 AND 5000),
 kind text NOT NULL CHECK(kind IN('text','choice')),options text[] NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'requested' CHECK(status IN('requested','accepted','answered','closed')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),deadline_at timestamptz NOT NULL,
 closed_reason text CHECK(closed_reason IN('customer','counselor','admin','expired')),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(owner_id<>counselor_user_id),CHECK((kind='text' AND cardinality(options)=0) OR(kind='choice' AND cardinality(options) BETWEEN 2 AND 6))
);
CREATE UNIQUE INDEX question_workflow_ticket_active ON private.question_workflows(ticket_id) WHERE status<>'closed';
CREATE INDEX question_workflow_owner_recent ON private.question_workflows(owner_id,created_at DESC);
CREATE INDEX question_workflow_counselor_recent ON private.question_workflows(counselor_user_id,created_at DESC);
CREATE TABLE private.question_workflow_answers(
 question_id uuid PRIMARY KEY REFERENCES private.question_workflows(id),author_id uuid NOT NULL REFERENCES auth.users(id),
 body text NOT NULL CHECK(char_length(body)<=3000),choice integer CHECK(choice BETWEEN 0 AND 5),created_at timestamptz NOT NULL DEFAULT now(),CHECK(choice IS NOT NULL OR char_length(btrim(body))>0)
);
CREATE TABLE private.question_workflow_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,question_id uuid REFERENCES private.question_workflows(id),ticket_id uuid REFERENCES private.question_workflow_tickets(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),kind text NOT NULL CHECK(kind IN('issue','hold','accept','consume','restore','close','inspect')),
 reason text,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX question_workflow_once_event ON private.question_workflow_events(question_id,kind) WHERE kind IN('hold','accept','consume','restore','close');
CREATE UNIQUE INDEX question_workflow_once_issue ON private.question_workflow_events(ticket_id) WHERE kind='issue';
ALTER TABLE private.question_workflow_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.question_workflow_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.question_workflow_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.question_workflow_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.question_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.question_workflow_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.question_workflow_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.question_workflow_settings,private.question_workflow_participants,private.question_workflow_policies,private.question_workflow_tickets,private.question_workflows,private.question_workflow_answers,private.question_workflow_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.question_workflow_policies_version_seq,private.question_workflow_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.qwf_actor(_write boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.support_require_user(); BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=a AND active) THEN RAISE EXCEPTION 'QWF_FORBIDDEN'; END IF;
 IF _write AND NOT EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test) THEN RAISE EXCEPTION 'QWF_DISABLED'; END IF;
 RETURN a;
END $$;
CREATE FUNCTION private.qwf_admin(_write boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.support_require_admin(); BEGIN
 IF _write AND NOT EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test) THEN RAISE EXCEPTION 'QWF_DISABLED'; END IF;
 RETURN a;
END $$;
-- This serializer never grants admin access implicitly. Admin inspection must log a reason first.
CREATE FUNCTION private.qwf_json(_id uuid,_inspection boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q private.question_workflows%ROWTYPE;a uuid:=auth.uid(); BEGIN
 SELECT * INTO q FROM private.question_workflows WHERE id=_id;
 IF NOT FOUND OR NOT (_inspection AND private.has_role(a,'admin') OR a IN(q.owner_id,q.counselor_user_id)) THEN RAISE EXCEPTION 'QWF_NOT_FOUND'; END IF;
 RETURN jsonb_build_object('id',q.id,'title',q.title,'body',q.body,'kind',q.kind,'options',q.options,'status',q.status,'revision',q.revision,
 'deadlineAt',q.deadline_at,'closedReason',q.closed_reason,'createdAt',q.created_at,'updatedAt',q.updated_at,'ticketId',q.ticket_id,'policyId',q.policy_id,
 'policyVersion',(SELECT version FROM private.question_workflow_policies WHERE id=q.policy_id),
 'ownerId',q.owner_id,'counselorId',q.counselor_id,'counselorUserId',q.counselor_user_id,
 'ownerAlias',(SELECT alias FROM private.question_workflow_participants WHERE user_id=q.owner_id),
 'counselorAlias',(SELECT alias FROM private.question_workflow_participants WHERE user_id=q.counselor_user_id),
 'answer',(SELECT jsonb_build_object('body',r.body,'choice',r.choice,'createdAt',r.created_at) FROM private.question_workflow_answers r WHERE r.question_id=q.id),
 'events',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'createdAt',e.created_at) ORDER BY e.id) FROM private.question_workflow_events e WHERE e.question_id=q.id AND e.kind<>'inspect'),'[]'::jsonb));
END $$;
-- Caller holds the question row lock. Ticket lock always follows the question lock.
CREATE FUNCTION private.qwf_close(_id uuid,_actor uuid,_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q private.question_workflows%ROWTYPE; BEGIN
 SELECT * INTO q FROM private.question_workflows WHERE id=_id FOR UPDATE;
 IF q.status='closed' THEN RETURN; END IF;
 PERFORM 1 FROM private.question_workflow_tickets WHERE id=q.ticket_id FOR UPDATE;
 IF q.status IN('requested','accepted') THEN
  UPDATE private.question_workflow_tickets SET state='available',revision=revision+1 WHERE id=q.ticket_id AND state='held';
  IF NOT FOUND THEN RAISE EXCEPTION 'QWF_LEDGER_CONFLICT'; END IF;
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind,reason) VALUES(q.id,q.ticket_id,_actor,'restore',_reason);
 END IF;
 UPDATE private.question_workflows SET status='closed',closed_reason=_reason,revision=revision+1,updated_at=now() WHERE id=q.id;
 INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind,reason) VALUES(q.id,q.ticket_id,_actor,'close',_reason);
END $$;
CREATE FUNCTION public.qwf_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor();p integer;total integer;q record;enabled boolean; BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
 SELECT allow_test INTO enabled FROM private.question_workflow_settings WHERE singleton;
 -- Explicit POST refresh is the execution owner for deadline reconciliation. No hidden timer or external worker.
 IF enabled THEN
  FOR q IN SELECT id FROM private.question_workflows WHERE a IN(owner_id,counselor_user_id) AND status IN('requested','accepted') AND deadline_at<=now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED LOOP
   PERFORM private.qwf_close(q.id,a,'expired');
  END LOOP;
 END IF;
 SELECT count(*) INTO total FROM private.question_workflows WHERE a IN(owner_id,counselor_user_id);
 p:=greatest(1,least(_page,greatest(1,ceil(total/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'enabled',enabled,'kind',(SELECT kind FROM private.question_workflow_participants WHERE user_id=a),'page',p,'size',20,'total',total,
 'items',COALESCE((SELECT jsonb_agg(private.qwf_json(x.id) ORDER BY x.created_at DESC,x.id) FROM(SELECT id,created_at FROM private.question_workflows WHERE a IN(owner_id,counselor_user_id) ORDER BY created_at DESC,id LIMIT 20 OFFSET(p-1)*20)x),'[]'::jsonb),
 'tickets',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'policyId',p.id,'policyVersion',p.version,'title',p.title,'deadlineMinutes',p.deadline_minutes,'state',t.state,'revision',t.revision) ORDER BY t.issued_at,t.id) FROM private.question_workflow_tickets t JOIN private.question_workflow_policies p ON p.id=t.policy_id WHERE t.owner_id=a),'[]'::jsonb),
 'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'alias',v.alias) ORDER BY v.alias,t.id) FROM public.tarotists t JOIN private.question_workflow_participants v ON v.user_id=t.user_id AND v.kind='counselor' AND v.active WHERE t.is_active AND t.user_id<>a),'[]'::jsonb));
END $$;
CREATE FUNCTION public.qwf_create(_ticket_id uuid,_counselor_id uuid,_title text,_body text,_kind text,_options text[],_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor(true);payload jsonb;cached jsonb;t private.question_workflow_tickets%ROWTYPE;c uuid;n integer;v_id uuid; BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=a AND kind='customer') THEN RAISE EXCEPTION 'QWF_FORBIDDEN'; END IF;
 payload:=jsonb_build_object('ticket',_ticket_id,'counselor',_counselor_id,'title',_title,'body',_body,'kind',_kind,'options',_options);
 cached:=private.support_cached_request(_request_id,'qwf_create',payload);
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',a,'item',private.qwf_json((cached->>'id')::uuid),'replayed',true); END IF;
 IF _ticket_id IS NULL OR _counselor_id IS NULL OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 120 OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 5000 OR _kind IS NULL OR _kind NOT IN('text','choice') OR _options IS NULL
 OR (_kind='text' AND cardinality(_options)<>0) OR (_kind='choice' AND cardinality(_options) NOT BETWEEN 2 AND 6)
 OR EXISTS(SELECT 1 FROM unnest(_options) o WHERE o IS NULL OR char_length(btrim(o)) NOT BETWEEN 1 AND 80)
 OR (SELECT count(DISTINCT lower(btrim(o))) FROM unnest(_options)o)<>cardinality(_options) THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
 SELECT user_id INTO c FROM public.tarotists WHERE id=_counselor_id AND is_active FOR SHARE;
 IF c IS NULL OR c=a OR NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=c AND kind='counselor' AND active) THEN RAISE EXCEPTION 'QWF_COUNSELOR_UNAVAILABLE'; END IF;
 SELECT * INTO t FROM private.question_workflow_tickets WHERE id=_ticket_id AND owner_id=a FOR UPDATE;
 IF NOT FOUND OR t.state<>'available' THEN RAISE EXCEPTION 'QWF_TICKET_UNAVAILABLE'; END IF;
 SELECT deadline_minutes INTO n FROM private.question_workflow_policies WHERE id=t.policy_id;
 INSERT INTO private.question_workflows(owner_id,counselor_id,counselor_user_id,ticket_id,policy_id,title,body,kind,options,deadline_at)
 VALUES(a,_counselor_id,c,t.id,t.policy_id,btrim(_title),btrim(_body),_kind,ARRAY(SELECT btrim(o) FROM unnest(_options)o),now()+make_interval(mins=>n)) RETURNING id INTO v_id;
 UPDATE private.question_workflow_tickets SET state='held',revision=revision+1 WHERE id=t.id;
 INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind) VALUES(v_id,t.id,a,'hold');
 PERFORM private.support_finish_request(_request_id,'qwf_create',payload,jsonb_build_object('id',v_id));
 RETURN jsonb_build_object('actorId',a,'item',private.qwf_json(v_id),'replayed',false);
END $$;
CREATE FUNCTION public.qwf_action(_id uuid,_action text,_expected_revision integer,_body text,_choice integer,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.support_require_user();isadmin boolean:=private.has_role(a,'admin');q private.question_workflows%ROWTYPE;c uuid;payload jsonb;cached jsonb; BEGIN
 IF isadmin THEN PERFORM private.qwf_admin(true); ELSE PERFORM private.qwf_actor(true); END IF;
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('accept','answer','close') OR _expected_revision IS NULL OR _expected_revision<1 OR _body IS NULL OR _reason IS NULL THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
 -- Lock current counselor linkage before the request to serialize reassignment with writes.
 SELECT t.user_id INTO c FROM public.tarotists t JOIN private.question_workflows w ON w.counselor_id=t.id WHERE w.id=_id FOR SHARE OF t;
 payload:=jsonb_build_object('id',_id,'action',_action,'revision',_expected_revision,'body',_body,'choice',_choice,'reason',_reason);
 cached:=private.support_cached_request(_request_id,'qwf_action',payload);
 SELECT * INTO q FROM private.question_workflows WHERE id=_id FOR UPDATE;
 IF NOT FOUND OR NOT (a IN(q.owner_id,q.counselor_user_id) OR isadmin AND _action='close') THEN RAISE EXCEPTION 'QWF_NOT_FOUND'; END IF;
 IF isadmin AND a NOT IN(q.owner_id,q.counselor_user_id) AND char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'QWF_REASON_REQUIRED'; END IF;
 IF _action IN('accept','answer') AND (a<>q.counselor_user_id OR c<>a OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=q.counselor_id AND is_active)) THEN RAISE EXCEPTION 'QWF_FORBIDDEN'; END IF;
 IF cached IS NOT NULL THEN
  IF isadmin AND a NOT IN(q.owner_id,q.counselor_user_id) THEN RETURN jsonb_build_object('actorId',a,'id',q.id,'status',q.status,'revision',q.revision,'replayed',true); END IF;
  RETURN jsonb_build_object('actorId',a,'item',private.qwf_json(q.id),'replayed',true);
 END IF;
 IF q.revision<>_expected_revision THEN RAISE EXCEPTION 'QWF_STALE'; END IF;
 IF q.status='closed' THEN RAISE EXCEPTION 'QWF_CLOSED'; END IF;
 IF q.status IN('requested','accepted') AND q.deadline_at<=now() THEN PERFORM private.qwf_close(q.id,a,'expired');
 ELSIF _action='close' THEN
  PERFORM private.qwf_close(q.id,a,CASE WHEN a=q.owner_id THEN 'customer' WHEN a=q.counselor_user_id THEN 'counselor' ELSE 'admin' END);
  IF isadmin AND a NOT IN(q.owner_id,q.counselor_user_id) THEN UPDATE private.question_workflow_events SET reason=btrim(_reason) WHERE question_id=q.id AND kind='close'; END IF;
 ELSIF _action='accept' THEN
  IF q.status<>'requested' THEN RAISE EXCEPTION 'QWF_STATE'; END IF;
  UPDATE private.question_workflows SET status='accepted',revision=revision+1,updated_at=now() WHERE id=q.id;
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind) VALUES(q.id,q.ticket_id,a,'accept');
 ELSE
  IF q.status<>'accepted' THEN RAISE EXCEPTION 'QWF_STATE'; END IF;
  IF char_length(btrim(_body))>3000 OR (q.kind='text' AND (_choice IS NOT NULL OR char_length(btrim(_body))=0)) OR (q.kind='choice' AND (_choice IS NULL OR _choice<0 OR _choice>=cardinality(q.options))) THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
  PERFORM 1 FROM private.question_workflow_tickets WHERE id=q.ticket_id FOR UPDATE;
  UPDATE private.question_workflow_tickets SET state='consumed',revision=revision+1 WHERE id=q.ticket_id AND state='held';
  IF NOT FOUND THEN RAISE EXCEPTION 'QWF_LEDGER_CONFLICT'; END IF;
  INSERT INTO private.question_workflow_answers(question_id,author_id,body,choice) VALUES(q.id,a,btrim(_body),_choice);
  UPDATE private.question_workflows SET status='answered',revision=revision+1,updated_at=now() WHERE id=q.id;
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind) VALUES(q.id,q.ticket_id,a,'consume');
 END IF;
 PERFORM private.support_finish_request(_request_id,'qwf_action',payload,jsonb_build_object('id',q.id));
 IF isadmin AND a NOT IN(q.owner_id,q.counselor_user_id) THEN RETURN (SELECT jsonb_build_object('actorId',a,'id',id,'status',status,'revision',revision,'replayed',false) FROM private.question_workflows WHERE id=q.id); END IF;
 RETURN jsonb_build_object('actorId',a,'item',private.qwf_json(q.id),'replayed',false);
END $$;
CREATE FUNCTION public.qwf_admin_policy(_title text,_deadline_minutes integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin(true);payload jsonb:=jsonb_build_object('title',_title,'minutes',_deadline_minutes);cached jsonb;v_id uuid; BEGIN
 cached:=private.support_cached_request(_request_id,'qwf_policy',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 OR _deadline_minutes IS NULL OR _deadline_minutes NOT BETWEEN 1 AND 10080 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 INSERT INTO private.question_workflow_policies(title,deadline_minutes,created_by)VALUES(btrim(_title),_deadline_minutes,a)RETURNING id INTO v_id;
 cached:=jsonb_build_object('id',v_id);PERFORM private.support_finish_request(_request_id,'qwf_policy',payload,cached);RETURN cached;
END $$;
CREATE FUNCTION public.qwf_admin_issue(_owner_id uuid,_policy_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin(true);payload jsonb:=jsonb_build_object('owner',_owner_id,'policy',_policy_id);cached jsonb;v_id uuid; BEGIN
 cached:=private.support_cached_request(_request_id,'qwf_issue',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 IF NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=_owner_id AND kind='customer' AND active) OR NOT EXISTS(SELECT 1 FROM private.question_workflow_policies WHERE id=_policy_id) THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
 -- Serialize and cap retained test entitlements; this is a safety bound, not an operating price/quota policy.
 PERFORM pg_advisory_xact_lock(hashtextextended('qwf_issue:'||_owner_id::text,0));
 IF(SELECT count(*) FROM private.question_workflow_tickets WHERE owner_id=_owner_id)>=50 THEN RAISE EXCEPTION 'QWF_LIMIT';END IF;
 INSERT INTO private.question_workflow_tickets(owner_id,policy_id)VALUES(_owner_id,_policy_id)RETURNING id INTO v_id;
 INSERT INTO private.question_workflow_events(ticket_id,actor_id,kind)VALUES(v_id,a,'issue');
 cached:=jsonb_build_object('id',v_id);PERFORM private.support_finish_request(_request_id,'qwf_issue',payload,cached);RETURN cached;
END $$;
CREATE FUNCTION public.qwf_admin_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin();total integer;p integer;BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 SELECT count(*) INTO total FROM private.question_workflows;p:=greatest(1,least(_page,greatest(1,ceil(total/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'enabled',(SELECT allow_test FROM private.question_workflow_settings WHERE singleton),'page',p,'size',20,'total',total,
 'policies',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'title',title,'version',version,'deadlineMinutes',deadline_minutes)ORDER BY version DESC)FROM private.question_workflow_policies),'[]'::jsonb),
 'participants',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',user_id,'alias',alias)ORDER BY alias)FROM private.question_workflow_participants WHERE kind='customer' AND active),'[]'::jsonb),
 'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.id,'ownerId',x.owner_id,'counselorUserId',x.counselor_user_id,'status',x.status,'revision',x.revision,'deadlineAt',x.deadline_at,'policyVersion',p.version)ORDER BY x.created_at DESC,x.id) FROM(SELECT * FROM private.question_workflows ORDER BY created_at DESC,id LIMIT 20 OFFSET(p-1)*20)x JOIN private.question_workflow_policies p ON p.id=x.policy_id),'[]'::jsonb),
 'events',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.id,'questionId',x.question_id,'ticketId',x.ticket_id,'ownerId',t.owner_id,'policyVersion',p.version,'actorId',x.actor_id,'kind',x.kind,'reason',x.reason,'createdAt',x.created_at)ORDER BY x.id DESC)FROM(SELECT * FROM private.question_workflow_events ORDER BY id DESC LIMIT 100)x JOIN private.question_workflow_tickets t ON t.id=x.ticket_id JOIN private.question_workflow_policies p ON p.id=t.policy_id),'[]'::jsonb));
END $$;
CREATE FUNCTION public.qwf_admin_inspect(_id uuid,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin();payload jsonb:=jsonb_build_object('id',_id,'reason',_reason);cached jsonb;q private.question_workflows%ROWTYPE;BEGIN
 IF _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'QWF_REASON_REQUIRED';END IF;
 cached:=private.support_cached_request(_request_id,'qwf_inspect',payload);SELECT * INTO q FROM private.question_workflows WHERE id=_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 IF cached IS NULL THEN
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind,reason)VALUES(q.id,q.ticket_id,a,'inspect',btrim(_reason));
  PERFORM private.support_finish_request(_request_id,'qwf_inspect',payload,jsonb_build_object('id',q.id));
 END IF;
 RETURN jsonb_build_object('actorId',a,'item',private.qwf_json(q.id,true),'replayed',cached IS NOT NULL);
END $$;
REVOKE ALL ON FUNCTION private.qwf_actor(boolean),private.qwf_admin(boolean),private.qwf_json(uuid,boolean),private.qwf_close(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.qwf_dashboard(integer),public.qwf_create(uuid,uuid,text,text,text,text[],uuid),public.qwf_action(uuid,text,integer,text,integer,text,uuid),public.qwf_admin_policy(text,integer,uuid),public.qwf_admin_issue(uuid,uuid,uuid),public.qwf_admin_dashboard(integer),public.qwf_admin_inspect(uuid,text,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.qwf_dashboard(integer),public.qwf_create(uuid,uuid,text,text,text,text[],uuid),public.qwf_action(uuid,text,integer,text,integer,text,uuid),public.qwf_admin_policy(text,integer,uuid),public.qwf_admin_issue(uuid,uuid,uuid),public.qwf_admin_dashboard(integer),public.qwf_admin_inspect(uuid,text,uuid) TO authenticated;
COMMIT;
