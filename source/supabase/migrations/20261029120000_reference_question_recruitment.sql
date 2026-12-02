-- 142. Public synthetic recruitment extends the existing question-workflow engine.
-- Existing private questions remain private. No operating price, payment or cash refund.
-- Explicit policy: one ticket held at creation, consumed on first answer; only zero-answer
-- cancellation/expiry restores it. Partial-answer close retains consumption. Settings stay off by default.
BEGIN;
ALTER TABLE private.question_workflow_policies ADD COLUMN scope text NOT NULL DEFAULT 'private' CHECK(scope IN('private','public')),
 ADD COLUMN target_count integer NOT NULL DEFAULT 1 CHECK(target_count BETWEEN 1 AND 10),
 ADD COLUMN eligibility text NOT NULL DEFAULT 'active_test_counselors' CHECK(eligibility='active_test_counselors'),
 ADD COLUMN consume_rule text NOT NULL DEFAULT 'first_answer' CHECK(consume_rule='first_answer'),
 ADD COLUMN empty_close_rule text NOT NULL DEFAULT 'restore' CHECK(empty_close_rule='restore'),
 ADD COLUMN partial_close_rule text NOT NULL DEFAULT 'retain_consumed' CHECK(partial_close_rule='retain_consumed'),
 ADD CONSTRAINT question_workflow_policy_scope CHECK((scope='private' AND target_count=1) OR(scope='public' AND target_count BETWEEN 2 AND 10));
ALTER TABLE private.question_workflows ALTER COLUMN counselor_id DROP NOT NULL,ALTER COLUMN counselor_user_id DROP NOT NULL,
 ADD COLUMN visibility text NOT NULL DEFAULT 'private' CHECK(visibility IN('private','public')),
 ADD COLUMN target_count integer NOT NULL DEFAULT 1 CHECK(target_count BETWEEN 1 AND 10),
 ADD COLUMN hidden boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT question_workflow_visibility CHECK((visibility='private' AND counselor_id IS NOT NULL AND counselor_user_id IS NOT NULL AND target_count=1) OR
 (visibility='public' AND counselor_id IS NULL AND counselor_user_id IS NULL AND target_count BETWEEN 2 AND 10));
ALTER TABLE private.question_workflow_answers DROP CONSTRAINT question_workflow_answers_pkey,
 ADD PRIMARY KEY(question_id,author_id), ADD COLUMN counselor_id uuid REFERENCES public.tarotists(id);
CREATE TABLE private.question_workflow_members(
 question_id uuid NOT NULL REFERENCES private.question_workflows(id),user_id uuid NOT NULL REFERENCES auth.users(id),
 counselor_id uuid NOT NULL REFERENCES public.tarotists(id),joined_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(question_id,user_id),UNIQUE(question_id,counselor_id)
);
ALTER TABLE private.question_workflow_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.question_workflow_members FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.question_workflow_events DROP CONSTRAINT question_workflow_events_kind_check;
ALTER TABLE private.question_workflow_events ADD CONSTRAINT question_workflow_events_kind_check CHECK(kind IN('issue','hold','accept','consume','restore','close','inspect','join','answer','edit','hide','unhide'));
CREATE UNIQUE INDEX question_workflow_member_event ON private.question_workflow_events(question_id,actor_id,kind) WHERE kind IN('join','answer');
CREATE INDEX question_workflow_public_recent ON private.question_workflows(created_at DESC,id) WHERE visibility='public' AND NOT hidden;
-- The old single-person endpoints cannot spend a ticket under incompatible public rules.
CREATE FUNCTION private.qwr_validate_scope() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p private.question_workflow_policies%ROWTYPE;BEGIN
 SELECT * INTO p FROM private.question_workflow_policies WHERE id=NEW.policy_id;
 IF p.scope<>NEW.visibility OR p.target_count<>NEW.target_count THEN RAISE EXCEPTION 'QWF_POLICY_SCOPE';END IF;
 IF TG_OP='UPDATE' AND (NEW.visibility<>OLD.visibility OR NEW.target_count<>OLD.target_count OR NEW.policy_id<>OLD.policy_id OR NEW.ticket_id<>OLD.ticket_id OR NEW.owner_id<>OLD.owner_id) THEN RAISE EXCEPTION 'QWF_IMMUTABLE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER question_workflow_scope BEFORE INSERT OR UPDATE ON private.question_workflows FOR EACH ROW EXECUTE FUNCTION private.qwr_validate_scope();

-- Private tables stay inaccessible. This projection exposes no owner UUID, ticket, audit reason,
-- private question, unpublished counselor profile or historical profile assignment to public viewers.
CREATE FUNCTION private.qwr_json(_id uuid,_inspection boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q private.question_workflows%ROWTYPE;a uuid:=auth.uid();allowed boolean;n integer;m integer;v jsonb;BEGIN
 SELECT * INTO q FROM private.question_workflows WHERE id=_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 IF q.visibility='private' THEN
  IF NOT(_inspection AND private.has_role(a,'admin')) THEN PERFORM private.qwf_actor();END IF;
  RETURN private.qwf_json(_id,_inspection)||jsonb_build_object('visibility','private','targetCount',1);
 END IF;
 allowed:=a=q.owner_id OR EXISTS(SELECT 1 FROM private.question_workflow_members WHERE question_id=q.id AND user_id=a);
 IF NOT (_inspection AND private.has_role(a,'admin')) AND NOT (
  (NOT q.hidden AND EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test)) OR
  allowed AND EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=a AND active)
 ) THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 SELECT count(*) INTO n FROM private.question_workflow_answers WHERE question_id=q.id;
 SELECT count(*) INTO m FROM private.question_workflow_members WHERE question_id=q.id;
 v:=jsonb_build_object('id',q.id,'title',q.title,'body',q.body,'kind',q.kind,'options',q.options,'visibility',q.visibility,'hidden',q.hidden,
 'status',q.status,'revision',q.revision,'deadlineAt',q.deadline_at,'deadlinePassed',q.deadline_at<=now(),'closedReason',q.closed_reason,'createdAt',q.created_at,'updatedAt',q.updated_at,
 'targetCount',q.target_count,'participantCount',m,'answerCount',n,'ownerAlias',(SELECT alias FROM private.question_workflow_participants WHERE user_id=q.owner_id),
 'policyVersion',(SELECT version FROM private.question_workflow_policies WHERE id=q.policy_id),
 'isOwner',COALESCE(a=q.owner_id,false),'joined',EXISTS(SELECT 1 FROM private.question_workflow_members WHERE question_id=q.id AND user_id=a),
 'myAnswer',EXISTS(SELECT 1 FROM private.question_workflow_answers WHERE question_id=q.id AND author_id=a),
 'canJoin',NOT q.hidden AND q.status<>'closed' AND q.deadline_at>now() AND m<q.target_count AND a IS NOT NULL AND a<>q.owner_id
  AND EXISTS(SELECT 1 FROM private.question_workflow_participants p JOIN public.tarotists t ON t.user_id=p.user_id WHERE p.user_id=a AND p.active AND p.kind='counselor' AND t.is_active)
  AND NOT EXISTS(SELECT 1 FROM private.question_workflow_members WHERE question_id=q.id AND user_id=a),
 'canAnswer',NOT q.hidden AND q.status<>'closed' AND q.deadline_at>now() AND EXISTS(SELECT 1 FROM private.question_workflow_members x JOIN public.tarotists t ON t.id=x.counselor_id
  JOIN private.question_workflow_participants p ON p.user_id=x.user_id WHERE x.question_id=q.id AND x.user_id=a AND t.user_id=a AND t.is_active AND p.active AND p.kind='counselor')
  AND NOT EXISTS(SELECT 1 FROM private.question_workflow_answers WHERE question_id=q.id AND author_id=a),
 'canEdit',COALESCE(a=q.owner_id,false) AND q.status<>'closed' AND NOT q.hidden AND m=0 AND q.deadline_at>now(),
 'choiceCounts',COALESCE((SELECT jsonb_agg((SELECT count(*) FROM private.question_workflow_answers r WHERE r.question_id=q.id AND r.choice=s.i)) FROM generate_series(0,cardinality(q.options)-1)s(i)),'[]'::jsonb),
 'answers',COALESCE((SELECT jsonb_agg(jsonb_build_object('body',r.body,'choice',r.choice,'createdAt',r.created_at,
  'counselor',CASE WHEN t.is_active AND t.user_id=r.author_id THEN jsonb_build_object('id',t.id,'name',t.name,'specialty',t.specialty) ELSE NULL END) ORDER BY r.created_at,r.author_id)
  FROM private.question_workflow_answers r LEFT JOIN public.tarotists t ON t.id=r.counselor_id WHERE r.question_id=q.id),'[]'::jsonb));
 IF allowed OR _inspection AND private.has_role(a,'admin') THEN
  v:=v||jsonb_build_object('events',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'createdAt',created_at) ORDER BY id) FROM private.question_workflow_events WHERE question_id=q.id AND kind<>'inspect'),'[]'::jsonb));
 END IF;
 IF a=q.owner_id THEN v:=v||jsonb_build_object('ticketId',q.ticket_id,'ticketState',(SELECT state FROM private.question_workflow_tickets WHERE id=q.ticket_id));END IF;
 RETURN v;
END $$;
-- Expiry is an explicit authenticated refresh/action, never a claim of independent scheduler execution.
CREATE FUNCTION private.qwr_expire(_actor uuid,_id uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r record;BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=_actor AND active) THEN RETURN;END IF;
 FOR r IN SELECT id FROM private.question_workflows WHERE visibility='public' AND status<>'closed' AND deadline_at<=now()
  AND (_id IS NULL OR id=_id) AND (NOT hidden OR owner_id=_actor OR EXISTS(SELECT 1 FROM private.question_workflow_members m WHERE m.question_id=question_workflows.id AND m.user_id=_actor))
  ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED LOOP PERFORM private.qwf_close(r.id,_actor,'expired');END LOOP;
END $$;
CREATE FUNCTION public.qwr_list(_scope text DEFAULT 'public',_kind text DEFAULT 'all',_status text DEFAULT 'all',_sort text DEFAULT 'recent',_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=auth.uid();ids uuid[];total integer;p integer;BEGIN
 IF _scope IS NULL OR _scope NOT IN('public','mine','participating') OR _kind IS NULL OR _kind NOT IN('all','text','choice') OR _status IS NULL OR _status NOT IN('all','open','closed') OR _sort IS NULL OR _sort NOT IN('recent','deadline','answers') OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 IF _scope<>'public' THEN PERFORM private.qwf_actor();END IF;
 SELECT array_agg(q.id ORDER BY CASE WHEN _sort='deadline' THEN q.deadline_at END ASC,CASE WHEN _sort='answers' THEN (SELECT count(*) FROM private.question_workflow_answers WHERE question_id=q.id) END DESC,q.created_at DESC,q.id) INTO ids
 FROM private.question_workflows q WHERE
  ((_scope='public' AND q.visibility='public' AND NOT q.hidden AND EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test)) OR
   (_scope='mine' AND q.owner_id=a) OR (_scope='participating' AND (q.counselor_user_id=a OR EXISTS(SELECT 1 FROM private.question_workflow_members m WHERE m.question_id=q.id AND m.user_id=a))))
 AND (_kind='all' OR q.kind=_kind) AND (_status='all' OR (_status='closed' AND (q.status='closed' OR q.deadline_at<=now())) OR (_status='open' AND q.status<>'closed' AND q.deadline_at>now()));
 total:=COALESCE(cardinality(ids),0);p:=greatest(1,least(_page,greatest(1,ceil(total/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'items',COALESCE((SELECT jsonb_agg(private.qwr_json(u.id) ORDER BY u.ord) FROM unnest(ids)WITH ORDINALITY u(id,ord) WHERE u.ord>(p-1)*20 AND u.ord<=p*20),'[]'::jsonb),'total',total,'page',p,'size',20);
END $$;
CREATE FUNCTION public.qwr_refresh(_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.support_require_user();BEGIN PERFORM private.qwr_expire(a,_id);RETURN jsonb_build_object('actorId',a);END $$;
CREATE FUNCTION public.qwr_get(_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('actorId',auth.uid(),'item',private.qwr_json(_id));
$$;
CREATE FUNCTION public.qwr_options() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor();BEGIN
 RETURN jsonb_build_object('actorId',a,'enabled',(SELECT allow_test FROM private.question_workflow_settings WHERE singleton),'kind',(SELECT kind FROM private.question_workflow_participants WHERE user_id=a),
 'tickets',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'state',t.state,'revision',t.revision,'policyId',p.id,'title',p.title,'version',p.version,'scope',p.scope,'targetCount',p.target_count,'deadlineMinutes',p.deadline_minutes)ORDER BY t.issued_at,t.id)
 FROM private.question_workflow_tickets t JOIN private.question_workflow_policies p ON p.id=t.policy_id WHERE t.owner_id=a),'[]'::jsonb),
 'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'alias',p.alias)ORDER BY p.alias,t.id)FROM public.tarotists t JOIN private.question_workflow_participants p ON p.user_id=t.user_id WHERE t.is_active AND p.active AND p.kind='counselor' AND t.user_id<>a),'[]'::jsonb),
 'myCounselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'alias',p.alias)ORDER BY t.id)FROM public.tarotists t JOIN private.question_workflow_participants p ON p.user_id=t.user_id WHERE t.is_active AND p.active AND p.kind='counselor' AND t.user_id=a),'[]'::jsonb));
END $$;
CREATE FUNCTION public.qwr_admin_policy(_title text,_deadline_minutes integer,_target_count integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin(true);payload jsonb:=jsonb_build_array(_title,_deadline_minutes,_target_count);cached jsonb;v uuid;BEGIN
 cached:=private.support_cached_request(_request_id,'qwr_policy',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 OR _deadline_minutes IS NULL OR _deadline_minutes NOT BETWEEN 1 AND 10080 OR _target_count IS NULL OR _target_count NOT BETWEEN 2 AND 10 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 INSERT INTO private.question_workflow_policies(title,deadline_minutes,scope,target_count,created_by)VALUES(btrim(_title),_deadline_minutes,'public',_target_count,a)RETURNING id INTO v;
 cached:=jsonb_build_object('id',v);PERFORM private.support_finish_request(_request_id,'qwr_policy',payload,cached);RETURN cached;
END $$;
CREATE FUNCTION public.qwr_create(_ticket_id uuid,_title text,_body text,_kind text,_options text[],_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor(true);t private.question_workflow_tickets%ROWTYPE;p private.question_workflow_policies%ROWTYPE;v uuid;payload jsonb:=jsonb_build_array(_ticket_id,_title,_body,_kind,_options);cached jsonb;BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=a AND kind='customer') THEN RAISE EXCEPTION 'QWF_FORBIDDEN';END IF;
 cached:=private.support_cached_request(_request_id,'qwr_create',payload);IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',a,'item',private.qwr_json((cached->>'id')::uuid),'replayed',true);END IF;
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 120 OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 5000 OR _kind IS NULL OR _kind NOT IN('text','choice') OR _options IS NULL
 OR (_kind='text' AND cardinality(_options)<>0) OR(_kind='choice' AND cardinality(_options) NOT BETWEEN 2 AND 6)
 OR EXISTS(SELECT 1 FROM unnest(_options)o WHERE o IS NULL OR char_length(btrim(o)) NOT BETWEEN 1 AND 80) OR(SELECT count(DISTINCT lower(btrim(o))) FROM unnest(_options)o)<>cardinality(_options) THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 SELECT * INTO t FROM private.question_workflow_tickets WHERE id=_ticket_id AND owner_id=a FOR UPDATE;
 IF NOT FOUND OR t.state<>'available' THEN RAISE EXCEPTION 'QWF_TICKET_UNAVAILABLE';END IF;
 SELECT * INTO p FROM private.question_workflow_policies WHERE id=t.policy_id;
 IF p.scope<>'public' THEN RAISE EXCEPTION 'QWF_POLICY_SCOPE';END IF;
 INSERT INTO private.question_workflows(owner_id,ticket_id,policy_id,title,body,kind,options,deadline_at,visibility,target_count)
 VALUES(a,t.id,p.id,btrim(_title),btrim(_body),_kind,ARRAY(SELECT btrim(o)FROM unnest(_options)o),now()+make_interval(mins=>p.deadline_minutes),'public',p.target_count)RETURNING id INTO v;
 UPDATE private.question_workflow_tickets SET state='held',revision=revision+1 WHERE id=t.id;
 INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind)VALUES(v,t.id,a,'hold');
 PERFORM private.support_finish_request(_request_id,'qwr_create',payload,jsonb_build_object('id',v));
 RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(v),'replayed',false);
END $$;
CREATE FUNCTION public.qwr_action(_id uuid,_action text,_expected_revision integer,_counselor_id uuid,_body text,_choice integer,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.support_require_user();ad boolean:=private.has_role(a,'admin');q private.question_workflows%ROWTYPE;m private.question_workflow_members%ROWTYPE;link uuid;profile_active boolean;payload jsonb:=jsonb_build_array(_id,_action,_expected_revision,_counselor_id,_body,_choice,_reason);cached jsonb;n integer;v integer;BEGIN
 IF ad THEN PERFORM private.qwf_admin(true);ELSE PERFORM private.qwf_actor(true);END IF;
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('join','answer','close','hide','unhide') OR _expected_revision IS NULL OR _expected_revision<1 OR _body IS NULL OR _reason IS NULL THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 -- Counselor row first, then actor request lock, question row, ticket: same order for reassignment safety.
 IF _action='join' THEN SELECT user_id,is_active INTO link,profile_active FROM public.tarotists WHERE id=_counselor_id FOR SHARE;
 ELSIF _action='answer' THEN SELECT t.user_id,t.is_active INTO link,profile_active FROM public.tarotists t JOIN private.question_workflow_members x ON x.counselor_id=t.id WHERE x.question_id=_id AND x.user_id=a FOR SHARE OF t;END IF;
 cached:=private.support_cached_request(_request_id,'qwr_action',payload);
 SELECT * INTO q FROM private.question_workflows WHERE id=_id AND visibility='public' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 IF _action IN('join','answer') AND (ad OR a=q.owner_id OR link IS DISTINCT FROM a OR NOT COALESCE(profile_active,false) OR NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=a AND kind='counselor' AND active)) THEN RAISE EXCEPTION 'QWF_FORBIDDEN';END IF;
 IF _action='close' AND a<>q.owner_id AND NOT ad OR _action IN('hide','unhide') AND NOT ad THEN RAISE EXCEPTION 'QWF_FORBIDDEN';END IF;
 IF ad AND char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'QWF_REASON_REQUIRED';END IF;
 IF NOT ad AND q.hidden THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 IF cached IS NOT NULL THEN
  IF ad THEN RETURN jsonb_build_object('actorId',a,'id',q.id,'replayed',true);END IF;
  RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(q.id),'replayed',true);
 END IF;
 IF q.revision<>_expected_revision THEN RAISE EXCEPTION 'QWF_STALE';END IF;
 IF _action IN('hide','unhide') THEN
  UPDATE private.question_workflows SET hidden=(_action='hide'),revision=revision+1,updated_at=now() WHERE id=q.id;
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind,reason)VALUES(q.id,q.ticket_id,a,_action,btrim(_reason));
 ELSIF q.status='closed' THEN RAISE EXCEPTION 'QWF_CLOSED';
 ELSIF q.deadline_at<=now() THEN PERFORM private.qwf_close(q.id,a,'expired');
 ELSIF _action='close' THEN
  PERFORM private.qwf_close(q.id,a,CASE WHEN ad THEN 'admin' ELSE 'customer' END);
  IF ad THEN UPDATE private.question_workflow_events SET reason=btrim(_reason)WHERE question_id=q.id AND kind='close';END IF;
 ELSIF _action='join' THEN
  IF EXISTS(SELECT 1 FROM private.question_workflow_members WHERE question_id=q.id AND (user_id=a OR counselor_id=_counselor_id)) THEN RAISE EXCEPTION 'QWF_ALREADY_JOINED';END IF;
  IF(SELECT count(*)FROM private.question_workflow_members WHERE question_id=q.id)>=q.target_count THEN RAISE EXCEPTION 'QWF_FULL';END IF;
  INSERT INTO private.question_workflow_members(question_id,user_id,counselor_id)VALUES(q.id,a,_counselor_id);
  UPDATE private.question_workflows SET status='accepted',revision=revision+1,updated_at=now()WHERE id=q.id;
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind)VALUES(q.id,q.ticket_id,a,'join');
 ELSE
  SELECT * INTO m FROM private.question_workflow_members WHERE question_id=q.id AND user_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'QWF_FORBIDDEN';END IF;
  IF EXISTS(SELECT 1 FROM private.question_workflow_answers WHERE question_id=q.id AND author_id=a)THEN RAISE EXCEPTION 'QWF_ALREADY_ANSWERED';END IF;
  IF char_length(btrim(_body))>3000 OR(q.kind='text' AND (_choice IS NOT NULL OR char_length(btrim(_body))=0))OR(q.kind='choice' AND (_choice IS NULL OR _choice<0 OR _choice>=cardinality(q.options)))THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
  SELECT count(*)INTO n FROM private.question_workflow_answers WHERE question_id=q.id;
  IF n=0 THEN
   UPDATE private.question_workflow_tickets SET state='consumed',revision=revision+1 WHERE id=q.ticket_id AND state='held';
   IF NOT FOUND THEN RAISE EXCEPTION 'QWF_LEDGER_CONFLICT';END IF;
   INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind)VALUES(q.id,q.ticket_id,a,'consume');
  END IF;
  INSERT INTO private.question_workflow_answers(question_id,author_id,counselor_id,body,choice)VALUES(q.id,a,m.counselor_id,btrim(_body),_choice);
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind)VALUES(q.id,q.ticket_id,a,'answer');
  UPDATE private.question_workflows SET status=CASE WHEN n+1>=target_count THEN 'answered' ELSE 'accepted' END,revision=revision+1,updated_at=now()WHERE id=q.id;
  IF n+1>=q.target_count THEN PERFORM private.qwf_close(q.id,a,'counselor');END IF;
 END IF;
 PERFORM private.support_finish_request(_request_id,'qwr_action',payload,jsonb_build_object('id',q.id));
 IF ad THEN RETURN jsonb_build_object('actorId',a,'id',q.id,'replayed',false);END IF;
 RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(q.id),'replayed',false);
END $$;
CREATE FUNCTION public.qwr_edit(_id uuid,_title text,_body text,_options text[],_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor(true);q private.question_workflows%ROWTYPE;payload jsonb:=jsonb_build_array(_id,_title,_body,_options,_expected_revision);cached jsonb;BEGIN
 cached:=private.support_cached_request(_request_id,'qwr_edit',payload);
 SELECT * INTO q FROM private.question_workflows WHERE id=_id AND owner_id=a AND visibility='public' FOR UPDATE;
 IF NOT FOUND OR q.hidden THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(q.id),'replayed',true);END IF;
 IF q.revision IS DISTINCT FROM _expected_revision THEN RAISE EXCEPTION 'QWF_STALE';END IF;
 IF q.status='closed' OR q.deadline_at<=now() OR EXISTS(SELECT 1 FROM private.question_workflow_members WHERE question_id=q.id) THEN RAISE EXCEPTION 'QWF_EDIT_LOCKED';END IF;
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 120 OR _body IS NULL OR char_length(btrim(_body))NOT BETWEEN 1 AND 5000 OR _options IS NULL
 OR(q.kind='text' AND cardinality(_options)<>0)OR(q.kind='choice' AND cardinality(_options)NOT BETWEEN 2 AND 6)
 OR EXISTS(SELECT 1 FROM unnest(_options)o WHERE o IS NULL OR char_length(btrim(o))NOT BETWEEN 1 AND 80)OR(SELECT count(DISTINCT lower(btrim(o)))FROM unnest(_options)o)<>cardinality(_options)THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 UPDATE private.question_workflows SET title=btrim(_title),body=btrim(_body),options=ARRAY(SELECT btrim(o)FROM unnest(_options)o),revision=revision+1,updated_at=now()WHERE id=q.id;
 INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind)VALUES(q.id,q.ticket_id,a,'edit');
 PERFORM private.support_finish_request(_request_id,'qwr_edit',payload,jsonb_build_object('id',q.id));
 RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(q.id),'replayed',false);
END $$;
CREATE FUNCTION public.qwr_admin_list(_page integer DEFAULT 1)RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin();n integer;p integer;BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 SELECT count(*)INTO n FROM private.question_workflows WHERE visibility='public';p:=greatest(1,least(_page,greatest(1,ceil(n/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'total',n,'page',p,'size',20,'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',q.id,'ownerAlias',v.alias,'status',q.status,'hidden',q.hidden,'revision',q.revision,'targetCount',q.target_count,'answerCount',(SELECT count(*)FROM private.question_workflow_answers WHERE question_id=q.id),'policyVersion',w.version,'createdAt',q.created_at)ORDER BY q.created_at DESC,q.id)
 FROM(SELECT * FROM private.question_workflows WHERE visibility='public'ORDER BY created_at DESC,id LIMIT 20 OFFSET(p-1)*20)q JOIN private.question_workflow_participants v ON v.user_id=q.owner_id JOIN private.question_workflow_policies w ON w.id=q.policy_id),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION private.qwr_validate_scope(),private.qwr_json(uuid,boolean),private.qwr_expire(uuid,uuid)FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.qwr_list(text,text,text,text,integer),public.qwr_get(uuid)FROM PUBLIC,service_role;
GRANT EXECUTE ON FUNCTION public.qwr_list(text,text,text,text,integer),public.qwr_get(uuid)TO anon,authenticated;
REVOKE ALL ON FUNCTION public.qwr_refresh(uuid),public.qwr_options(),public.qwr_admin_policy(text,integer,integer,uuid),public.qwr_create(uuid,text,text,text,text[],uuid),public.qwr_action(uuid,text,integer,uuid,text,integer,text,uuid),public.qwr_edit(uuid,text,text,text[],integer,uuid),public.qwr_admin_list(integer)FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.qwr_refresh(uuid),public.qwr_options(),public.qwr_admin_policy(text,integer,integer,uuid),public.qwr_create(uuid,text,text,text,text[],uuid),public.qwr_action(uuid,text,integer,uuid,text,integer,text,uuid),public.qwr_edit(uuid,text,text,text[],integer,uuid),public.qwr_admin_list(integer)TO authenticated;
-- GENERATED LEGACY ADAPTERS: same private behavior, with explicit public separation.
CREATE OR REPLACE FUNCTION private.qwf_json(_id uuid,_inspection boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q private.question_workflows%ROWTYPE;a uuid:=auth.uid(); BEGIN
 SELECT * INTO q FROM private.question_workflows WHERE id=_id;
 IF FOUND AND q.visibility='public' THEN RETURN private.qwr_json(_id,_inspection); END IF;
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
CREATE OR REPLACE FUNCTION private.qwf_close(_id uuid,_actor uuid,_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q private.question_workflows%ROWTYPE; BEGIN
 SELECT * INTO q FROM private.question_workflows WHERE id=_id FOR UPDATE;
 IF q.status='closed' THEN RETURN; END IF;
 PERFORM 1 FROM private.question_workflow_tickets WHERE id=q.ticket_id FOR UPDATE;
 IF q.status IN('requested','accepted') AND NOT EXISTS(SELECT 1 FROM private.question_workflow_answers WHERE question_id=q.id) THEN
  UPDATE private.question_workflow_tickets SET state='available',revision=revision+1 WHERE id=q.ticket_id AND state='held';
  IF NOT FOUND THEN RAISE EXCEPTION 'QWF_LEDGER_CONFLICT'; END IF;
  INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind,reason) VALUES(q.id,q.ticket_id,_actor,'restore',_reason);
 END IF;
 UPDATE private.question_workflows SET status='closed',closed_reason=_reason,revision=revision+1,updated_at=now() WHERE id=q.id;
 INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind,reason) VALUES(q.id,q.ticket_id,_actor,'close',_reason);
END $$;
CREATE OR REPLACE FUNCTION public.qwf_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor();p integer;total integer;q record;enabled boolean; BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
 SELECT allow_test INTO enabled FROM private.question_workflow_settings WHERE singleton;
 -- Explicit POST refresh is the execution owner for deadline reconciliation. No hidden timer or external worker.
 IF enabled THEN
  FOR q IN SELECT id FROM private.question_workflows WHERE visibility='private' AND a IN(owner_id,counselor_user_id) AND status IN('requested','accepted') AND deadline_at<=now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED LOOP
   PERFORM private.qwf_close(q.id,a,'expired');
  END LOOP;
 END IF;
 SELECT count(*) INTO total FROM private.question_workflows WHERE visibility='private' AND a IN(owner_id,counselor_user_id);
 p:=greatest(1,least(_page,greatest(1,ceil(total/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'enabled',enabled,'kind',(SELECT kind FROM private.question_workflow_participants WHERE user_id=a),'page',p,'size',20,'total',total,
 'items',COALESCE((SELECT jsonb_agg(private.qwf_json(x.id) ORDER BY x.created_at DESC,x.id) FROM(SELECT id,created_at FROM private.question_workflows WHERE visibility='private' AND a IN(owner_id,counselor_user_id) ORDER BY created_at DESC,id LIMIT 20 OFFSET(p-1)*20)x),'[]'::jsonb),
 'tickets',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'policyId',p.id,'policyVersion',p.version,'title',p.title,'deadlineMinutes',p.deadline_minutes,'state',t.state,'revision',t.revision) ORDER BY t.issued_at,t.id) FROM private.question_workflow_tickets t JOIN private.question_workflow_policies p ON p.id=t.policy_id WHERE t.owner_id=a AND p.scope='private'),'[]'::jsonb),
 'counselors',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'alias',v.alias) ORDER BY v.alias,t.id) FROM public.tarotists t JOIN private.question_workflow_participants v ON v.user_id=t.user_id AND v.kind='counselor' AND v.active WHERE t.is_active AND t.user_id<>a),'[]'::jsonb));
END $$;
CREATE OR REPLACE FUNCTION public.qwf_admin_dashboard(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_admin();total integer;p integer;BEGIN
 IF _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 SELECT count(*) INTO total FROM private.question_workflows WHERE visibility='private';p:=greatest(1,least(_page,greatest(1,ceil(total/20.0)::integer)));
 RETURN jsonb_build_object('actorId',a,'enabled',(SELECT allow_test FROM private.question_workflow_settings WHERE singleton),'page',p,'size',20,'total',total,
 'policies',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'title',title,'version',version,'deadlineMinutes',deadline_minutes,'scope',scope,'targetCount',target_count)ORDER BY version DESC)FROM private.question_workflow_policies),'[]'::jsonb),
 'participants',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',user_id,'alias',alias)ORDER BY alias)FROM private.question_workflow_participants WHERE kind='customer' AND active),'[]'::jsonb),
 'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.id,'ownerId',x.owner_id,'counselorUserId',x.counselor_user_id,'status',x.status,'revision',x.revision,'deadlineAt',x.deadline_at,'policyVersion',p.version)ORDER BY x.created_at DESC,x.id) FROM(SELECT * FROM private.question_workflows WHERE visibility='private' ORDER BY created_at DESC,id LIMIT 20 OFFSET(p-1)*20)x JOIN private.question_workflow_policies p ON p.id=x.policy_id),'[]'::jsonb),
 'events',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',x.id,'questionId',x.question_id,'ticketId',x.ticket_id,'ownerId',t.owner_id,'policyVersion',p.version,'actorId',x.actor_id,'kind',x.kind,'reason',x.reason,'createdAt',x.created_at)ORDER BY x.id DESC)FROM(SELECT * FROM private.question_workflow_events ORDER BY id DESC LIMIT 100)x JOIN private.question_workflow_tickets t ON t.id=x.ticket_id JOIN private.question_workflow_policies p ON p.id=t.policy_id),'[]'::jsonb));
END $$;
COMMIT;
