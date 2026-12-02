-- 145. Restrict the original single-counselor action endpoint to private workflows.
-- SQL142 remains immutable. Public rows have nullable counselor ownership; never use
-- its original IN-based private permission expression for those rows.
BEGIN;
CREATE OR REPLACE FUNCTION public.qwf_action(_id uuid,_action text,_expected_revision integer,_body text,_choice integer,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.support_require_user();isadmin boolean:=private.has_role(a,'admin');q private.question_workflows%ROWTYPE;c uuid;payload jsonb;cached jsonb; BEGIN
 IF isadmin THEN PERFORM private.qwf_admin(true); ELSE PERFORM private.qwf_actor(true); END IF;
 IF _id IS NULL OR _action IS NULL OR _action NOT IN('accept','answer','close') OR _expected_revision IS NULL OR _expected_revision<1 OR _body IS NULL OR _reason IS NULL THEN RAISE EXCEPTION 'QWF_INVALID'; END IF;
 -- Lock current counselor linkage before the request to serialize reassignment with writes.
 SELECT t.user_id INTO c FROM public.tarotists t JOIN private.question_workflows w ON w.counselor_id=t.id WHERE w.id=_id FOR SHARE OF t;
 payload:=jsonb_build_object('id',_id,'action',_action,'revision',_expected_revision,'body',_body,'choice',_choice,'reason',_reason);
 cached:=private.support_cached_request(_request_id,'qwf_action',payload);
 SELECT * INTO q FROM private.question_workflows WHERE id=_id AND visibility='private' FOR UPDATE;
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

-- Judge cutoff at execution/row-lock acquisition, never a stale transaction start time.
CREATE OR REPLACE FUNCTION public.qwr_action(_id uuid,_action text,_expected_revision integer,_counselor_id uuid,_body text,_choice integer,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
 ELSIF q.deadline_at<=clock_timestamp() THEN PERFORM private.qwf_close(q.id,a,'expired');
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

-- Judge cutoff at execution/row-lock acquisition, never a stale transaction start time.
CREATE OR REPLACE FUNCTION public.qwr_edit(_id uuid,_title text,_body text,_options text[],_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=private.qwf_actor(true);q private.question_workflows%ROWTYPE;payload jsonb:=jsonb_build_array(_id,_title,_body,_options,_expected_revision);cached jsonb;BEGIN
 cached:=private.support_cached_request(_request_id,'qwr_edit',payload);
 SELECT * INTO q FROM private.question_workflows WHERE id=_id AND owner_id=a AND visibility='public' FOR UPDATE;
 IF NOT FOUND OR q.hidden THEN RAISE EXCEPTION 'QWF_NOT_FOUND';END IF;
 IF cached IS NOT NULL THEN RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(q.id),'replayed',true);END IF;
 IF q.revision IS DISTINCT FROM _expected_revision THEN RAISE EXCEPTION 'QWF_STALE';END IF;
 IF q.status='closed' OR q.deadline_at<=clock_timestamp() OR EXISTS(SELECT 1 FROM private.question_workflow_members WHERE question_id=q.id) THEN RAISE EXCEPTION 'QWF_EDIT_LOCKED';END IF;
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 120 OR _body IS NULL OR char_length(btrim(_body))NOT BETWEEN 1 AND 5000 OR _options IS NULL
 OR(q.kind='text' AND cardinality(_options)<>0)OR(q.kind='choice' AND cardinality(_options)NOT BETWEEN 2 AND 6)
 OR EXISTS(SELECT 1 FROM unnest(_options)o WHERE o IS NULL OR char_length(btrim(o))NOT BETWEEN 1 AND 80)OR(SELECT count(DISTINCT lower(btrim(o)))FROM unnest(_options)o)<>cardinality(_options)THEN RAISE EXCEPTION 'QWF_INVALID';END IF;
 UPDATE private.question_workflows SET title=btrim(_title),body=btrim(_body),options=ARRAY(SELECT btrim(o)FROM unnest(_options)o),revision=revision+1,updated_at=now()WHERE id=q.id;
 INSERT INTO private.question_workflow_events(question_id,ticket_id,actor_id,kind)VALUES(q.id,q.ticket_id,a,'edit');
 PERFORM private.support_finish_request(_request_id,'qwr_edit',payload,jsonb_build_object('id',q.id));
 RETURN jsonb_build_object('actorId',a,'item',private.qwr_json(q.id),'replayed',false);
END $$;

-- Judge cutoff at execution/row-lock acquisition, never a stale transaction start time.
CREATE OR REPLACE FUNCTION private.qwr_expire(_actor uuid,_id uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r record;BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.question_workflow_settings WHERE singleton AND allow_test) OR NOT EXISTS(SELECT 1 FROM private.question_workflow_participants WHERE user_id=_actor AND active) THEN RETURN;END IF;
 FOR r IN SELECT id FROM private.question_workflows WHERE visibility='public' AND status<>'closed' AND deadline_at<=clock_timestamp()
  AND (_id IS NULL OR id=_id) AND (NOT hidden OR owner_id=_actor OR EXISTS(SELECT 1 FROM private.question_workflow_members m WHERE m.question_id=question_workflows.id AND m.user_id=_actor))
  ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED LOOP PERFORM private.qwf_close(r.id,_actor,'expired');END LOOP;
END $$;
COMMIT;
