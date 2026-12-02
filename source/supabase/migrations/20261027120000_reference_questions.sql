-- Free questions and verified counselor answers. No price, payment or provider calls.
-- Depends on reference_support (request ledger and role guards), existing tarotists/profiles.
BEGIN;
CREATE TABLE private.qna_questions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), author_id uuid NOT NULL REFERENCES auth.users(id),
 title text NOT NULL, body text NOT NULL, kind text NOT NULL CHECK(kind IN ('choice','text')),
 options jsonb NOT NULL DEFAULT '[]', visibility text NOT NULL CHECK(visibility IN ('public','private')),
 recipient_id uuid REFERENCES public.tarotists(id), anonymous boolean NOT NULL DEFAULT true, author_label text NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','open','closed')),
 revision integer NOT NULL DEFAULT 1, hidden boolean NOT NULL DEFAULT false, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(char_length(title) BETWEEN 1 AND 120 AND char_length(body) BETWEEN 1 AND 5000),
 CHECK(visibility='public' OR recipient_id IS NOT NULL)
);
CREATE TABLE private.qna_answers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), question_id uuid NOT NULL REFERENCES private.qna_questions(id),
 author_id uuid NOT NULL REFERENCES auth.users(id), counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 choice integer, body text NOT NULL, hidden boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(question_id,author_id),
 CHECK(char_length(body)<=3000)
);
CREATE TABLE private.qna_reactions (
 question_id uuid NOT NULL REFERENCES private.qna_questions(id), actor_id uuid NOT NULL REFERENCES auth.users(id),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(question_id,actor_id)
);
CREATE TABLE private.qna_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), question_id uuid NOT NULL REFERENCES private.qna_questions(id),
 answer_id uuid REFERENCES private.qna_answers(id), reporter_id uuid NOT NULL REFERENCES auth.users(id),
 reason text NOT NULL, reported_text text NOT NULL CHECK(char_length(reported_text)<=8000), status text NOT NULL DEFAULT 'open', created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(char_length(reason) BETWEEN 5 AND 500)
);
CREATE UNIQUE INDEX qna_report_once ON private.qna_reports(question_id,reporter_id,COALESCE(answer_id,'00000000-0000-0000-0000-000000000000'::uuid));
CREATE TABLE private.qna_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL REFERENCES auth.users(id),
 question_id uuid NOT NULL REFERENCES private.qna_questions(id), answer_id uuid,
 action text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.qna_questions(created_at DESC,id);
CREATE INDEX ON private.qna_questions(author_id,created_at DESC);
CREATE INDEX ON private.qna_questions(recipient_id,created_at DESC);
CREATE INDEX ON private.qna_answers(question_id,created_at,id);
ALTER TABLE private.qna_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.qna_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.qna_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.qna_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.qna_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.qna_questions,private.qna_answers,private.qna_reactions,private.qna_reports,private.qna_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.qna_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.qna_visible(_q private.qna_questions) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT _q.deleted_at IS NULL AND (_q.author_id=auth.uid() OR (NOT _q.hidden AND _q.status<>'draft' AND
 (_q.visibility='public' OR EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=_q.recipient_id AND t.user_id=auth.uid() AND t.is_active))))
$$;
CREATE FUNCTION private.qna_question_json(_q private.qna_questions) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_q.id,'title',_q.title,'body',_q.body,'kind',_q.kind,'options',_q.options,
 'visibility',_q.visibility,'recipientId',CASE WHEN _q.author_id=auth.uid() THEN _q.recipient_id ELSE NULL END,
 'anonymous',_q.anonymous,'authorLabel',CASE WHEN _q.anonymous THEN '익명' ELSE _q.author_label END,
 'status',_q.status,'hidden',_q.hidden,'revision',_q.revision,'createdAt',_q.created_at,'isOwner',COALESCE(_q.author_id=auth.uid(),false),
 'answerCount',(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND NOT a.hidden AND t.is_active),
 'reactionCount',(SELECT count(*) FROM private.qna_reactions r WHERE r.question_id=_q.id),
 'liked',EXISTS(SELECT 1 FROM private.qna_reactions r WHERE r.question_id=_q.id AND r.actor_id=auth.uid()),
 'canEdit',COALESCE(_q.author_id=auth.uid() AND NOT _q.hidden AND _q.status<>'closed' AND NOT EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=_q.id),false))
$$;
CREATE FUNCTION private.qna_detail(_q private.qna_questions,_admin boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('question',private.qna_question_json(_q),
 'answers',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'body',a.body,'choice',a.choice,'counselorId',a.counselor_id,'counselorName',t.name,'specialty',t.specialty,'createdAt',a.created_at,'hidden',a.hidden) ORDER BY a.created_at,a.id)
 FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND (_admin OR (NOT a.hidden AND t.is_active))),'[]'::jsonb),
 'choices',COALESCE((SELECT jsonb_agg(jsonb_build_object('index',o.ordinality-1,'label',o.value,'count',(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND a.choice=o.ordinality-1 AND NOT a.hidden AND t.is_active))) FROM jsonb_array_elements_text(_q.options) WITH ORDINALITY o),'[]'::jsonb),
 'hasAnswered',EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=_q.id AND author_id=auth.uid()),
 'canAnswer',COALESCE(NOT _q.hidden AND _q.status='open' AND _q.author_id<>auth.uid() AND private.qna_visible(_q) AND EXISTS(SELECT 1 FROM public.tarotists t WHERE t.user_id=auth.uid() AND t.is_active AND (_q.visibility='public' OR t.id=_q.recipient_id)) AND NOT EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=_q.id AND author_id=auth.uid()),false))
$$;
CREATE FUNCTION public.qna_list(_query text DEFAULT '',_kind text DEFAULT 'all',_access text DEFAULT 'all',_scope text DEFAULT 'all',_sort text DEFAULT 'recent',_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result jsonb; total bigint;
BEGIN
 IF _query IS NULL OR char_length(_query)>80 OR _kind IS NULL OR _kind NOT IN ('all','choice','text') OR _access IS NULL OR _access NOT IN ('all','public') OR _scope IS NULL OR _scope NOT IN ('all','mine','inbox') OR _sort IS NULL OR _sort NOT IN ('recent','popular','participation') OR _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 IF _scope<>'all' THEN PERFORM private.support_require_user();END IF;
 WITH visible AS (SELECT q.*,(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=q.id AND NOT a.hidden AND t.is_active) answers,(SELECT count(*) FROM private.qna_reactions r WHERE r.question_id=q.id) likes
 FROM private.qna_questions q WHERE private.qna_visible(q) AND (_query='' OR position(lower(btrim(_query)) in lower(q.title||' '||q.body))>0) AND (_kind='all' OR q.kind=_kind) AND (_access='all' OR q.visibility='public')
 AND CASE _scope WHEN 'mine' THEN q.author_id=auth.uid() WHEN 'inbox' THEN q.status<>'draft' AND EXISTS(SELECT 1 FROM public.tarotists t WHERE t.id=q.recipient_id AND t.user_id=auth.uid() AND t.is_active) ELSE q.status<>'draft' END),
 ranked AS (SELECT v.id,row_number() OVER(ORDER BY CASE WHEN _sort='popular' THEN v.likes END DESC,CASE WHEN _sort='participation' THEN v.answers END DESC,v.created_at DESC,v.id DESC) n FROM visible v)
 SELECT COALESCE((SELECT jsonb_agg(private.qna_question_json(q) ORDER BY r.n) FROM ranked r JOIN private.qna_questions q ON q.id=r.id WHERE r.n BETWEEN (_page-1)*20+1 AND _page*20),'[]'::jsonb),(SELECT count(*) FROM visible) INTO result,total;
 RETURN jsonb_build_object('items',result,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.qna_get(_question_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.qna_questions;
BEGIN SELECT * INTO q FROM private.qna_questions WHERE id=_question_id;IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;RETURN private.qna_detail(q);END $$;
CREATE FUNCTION public.qna_counselors() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name,'specialty',specialty) ORDER BY name,id),'[]'::jsonb) FROM public.tarotists WHERE is_active AND user_id IS NOT NULL
$$;
CREATE FUNCTION public.qna_save(_question_id uuid,_title text,_body text,_kind text,_options jsonb,_visibility text,_recipient_id uuid,_anonymous boolean,_publish boolean,_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; q private.qna_questions; payload jsonb; cached jsonb; label text;
BEGIN
 actor:=private.support_require_user();
 IF _title IS NULL OR btrim(_title,E' \t\n\r')='' OR char_length(_title)>120 OR _body IS NULL OR btrim(_body,E' \t\n\r')='' OR char_length(_body)>5000 OR _kind IS NULL OR _kind NOT IN ('choice','text') OR _visibility IS NULL OR _visibility NOT IN ('public','private') OR _anonymous IS NULL OR _publish IS NULL OR _revision IS NULL OR _revision<0 OR _options IS NULL OR jsonb_typeof(_options)<>'array' THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 IF (_kind='text' AND jsonb_array_length(_options)<>0) OR (_kind='choice' AND (jsonb_array_length(_options) NOT BETWEEN 2 AND 6 OR EXISTS(SELECT 1 FROM jsonb_array_elements(_options) o WHERE jsonb_typeof(o)<>'string') OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(_options) o WHERE btrim(o,E' \t\n\r')='' OR char_length(o)>80) OR (SELECT count(DISTINCT lower(btrim(o))) FROM jsonb_array_elements_text(_options) o)<>jsonb_array_length(_options))) THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 IF _visibility='private' AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=_recipient_id AND is_active AND user_id IS NOT NULL AND user_id<>actor) THEN RAISE EXCEPTION 'QNA_RECIPIENT';END IF;
 payload:=jsonb_build_array(_question_id,btrim(_title),btrim(_body),_kind,_options,_visibility,_recipient_id,_anonymous,_publish,_revision);cached:=private.support_cached_request(_request_id,'qna_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('qna-write:'||actor::text,0));
 SELECT COALESCE(NULLIF(btrim(display_name),''),'회원') INTO label FROM public.profiles WHERE user_id=actor;label:=left(COALESCE(label,'회원'),80);
 IF _question_id IS NULL THEN
  IF _revision<>0 THEN RAISE EXCEPTION 'QNA_CONFLICT';END IF;
  IF (SELECT count(*) FROM private.qna_questions WHERE author_id=actor AND created_at>now()-interval '24 hours')>=10 THEN RAISE EXCEPTION 'QNA_RATE_LIMIT';END IF;
  INSERT INTO private.qna_questions(author_id,title,body,kind,options,visibility,recipient_id,anonymous,author_label,status) VALUES(actor,btrim(_title),btrim(_body),_kind,_options,_visibility,CASE WHEN _visibility='private' THEN _recipient_id END,_anonymous,label,CASE WHEN _publish THEN 'open' ELSE 'draft' END) RETURNING * INTO q;
 ELSE
  SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
  IF NOT FOUND OR q.author_id<>actor OR q.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'QNA_FORBIDDEN';END IF;
  IF q.revision<>_revision THEN RAISE EXCEPTION 'QNA_CONFLICT';END IF;
  IF q.hidden OR q.status='closed' OR EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=q.id) THEN RAISE EXCEPTION 'QNA_LOCKED';END IF;
  IF q.status='open' AND NOT _publish THEN RAISE EXCEPTION 'QNA_LOCKED';END IF;
  UPDATE private.qna_questions SET title=btrim(_title),body=btrim(_body),kind=_kind,options=_options,visibility=_visibility,recipient_id=CASE WHEN _visibility='private' THEN _recipient_id END,anonymous=_anonymous,author_label=label,status=CASE WHEN _publish THEN 'open' ELSE 'draft' END,revision=revision+1,updated_at=now() WHERE id=q.id RETURNING * INTO q;
 END IF;
 RETURN private.support_finish_request(_request_id,'qna_save',payload,private.qna_question_json(q));
END $$;
CREATE FUNCTION public.qna_answer(_question_id uuid,_choice integer,_body text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; counselor uuid; q private.qna_questions; payload jsonb; cached jsonb; answer_id uuid;
BEGIN actor:=private.support_require_user();
 IF _body IS NULL OR char_length(_body)>3000 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT id INTO counselor FROM public.tarotists WHERE user_id=actor AND is_active ORDER BY id LIMIT 1;
 IF counselor IS NULL THEN RAISE EXCEPTION 'QNA_COUNSELOR_REQUIRED';END IF;
 payload:=jsonb_build_array(_question_id,_choice,btrim(_body));cached:=private.support_cached_request(_request_id,'qna_answer',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
 IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF q.author_id=actor OR (q.visibility='private' AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=q.recipient_id AND user_id=actor AND is_active)) THEN RAISE EXCEPTION 'QNA_FORBIDDEN';END IF;
 IF q.visibility='private' THEN counselor:=q.recipient_id;END IF;
 IF q.status<>'open' OR q.hidden THEN RAISE EXCEPTION 'QNA_CLOSED';END IF;
 IF (q.kind='choice' AND (_choice IS NULL OR _choice<0 OR _choice>=jsonb_array_length(q.options))) OR (q.kind='text' AND (_choice IS NOT NULL OR btrim(_body,E' \t\n\r')='')) THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 IF EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=q.id AND author_id=actor) THEN RAISE EXCEPTION 'QNA_ALREADY_ANSWERED';END IF;
 INSERT INTO private.qna_answers(question_id,author_id,counselor_id,choice,body) VALUES(q.id,actor,counselor,_choice,btrim(_body)) RETURNING id INTO answer_id;
 UPDATE private.qna_questions SET revision=revision+1,updated_at=now() WHERE id=q.id;
 RETURN private.support_finish_request(_request_id,'qna_answer',payload,jsonb_build_object('answerId',answer_id));END $$;
CREATE FUNCTION public.qna_set_status(_question_id uuid,_action text,_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; q private.qna_questions; payload jsonb; cached jsonb;
BEGIN actor:=private.support_require_user();IF _action IS NULL OR _action NOT IN ('close','delete') OR _revision IS NULL THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 payload:=jsonb_build_array(_question_id,_action,_revision);cached:=private.support_cached_request(_request_id,'qna_status',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
 IF NOT FOUND OR q.author_id<>actor OR q.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'QNA_FORBIDDEN';END IF;
 IF q.revision<>_revision THEN RAISE EXCEPTION 'QNA_CONFLICT';END IF;
 IF _action='close' AND q.status<>'open' THEN RAISE EXCEPTION 'QNA_CLOSED';END IF;
 UPDATE private.qna_questions SET status=CASE WHEN _action='close' THEN 'closed' ELSE status END,deleted_at=CASE WHEN _action='delete' THEN now() ELSE deleted_at END,revision=revision+1,updated_at=now() WHERE id=q.id;
 RETURN private.support_finish_request(_request_id,'qna_status',payload,jsonb_build_object('action',_action));END $$;
CREATE FUNCTION public.qna_react(_question_id uuid,_liked boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; q private.qna_questions;
BEGIN actor:=private.support_require_user();IF _liked IS NULL THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
 IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) OR q.status='draft' OR q.hidden THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF _liked THEN INSERT INTO private.qna_reactions(question_id,actor_id) VALUES(q.id,actor) ON CONFLICT DO NOTHING;ELSE DELETE FROM private.qna_reactions WHERE question_id=q.id AND actor_id=actor;END IF;
 RETURN jsonb_build_object('liked',_liked);END $$;
CREATE FUNCTION public.qna_report(_question_id uuid,_answer_id uuid,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; q private.qna_questions; payload jsonb; cached jsonb; report_id uuid;
BEGIN actor:=private.support_require_user();IF _reason IS NULL OR char_length(btrim(_reason,E' \t\n\r')) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 payload:=jsonb_build_array(_question_id,_answer_id,btrim(_reason));cached:=private.support_cached_request(_request_id,'qna_report',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('qna-report:'||actor::text,0));
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
 IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) OR q.status='draft' OR q.hidden THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF _answer_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.qna_answers WHERE id=_answer_id AND question_id=q.id AND NOT hidden) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF EXISTS(SELECT 1 FROM private.qna_reports WHERE question_id=q.id AND answer_id IS NOT DISTINCT FROM _answer_id AND reporter_id=actor) THEN RAISE EXCEPTION 'QNA_ALREADY_REPORTED';END IF;
 IF (SELECT count(*) FROM private.qna_reports WHERE reporter_id=actor AND created_at>now()-interval '24 hours')>=5 THEN RAISE EXCEPTION 'QNA_RATE_LIMIT';END IF;
 INSERT INTO private.qna_reports(question_id,answer_id,reporter_id,reason,reported_text) VALUES(q.id,_answer_id,actor,btrim(_reason),CASE WHEN _answer_id IS NULL THEN q.title||E'\n'||q.body ELSE (SELECT COALESCE(q.options->>a.choice,'')||E'\n'||a.body FROM private.qna_answers a WHERE a.id=_answer_id) END) RETURNING id INTO report_id;
 RETURN private.support_finish_request(_request_id,'qna_report',payload,jsonb_build_object('reportId',report_id));END $$;
CREATE FUNCTION public.qna_admin_reports(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result jsonb;BEGIN PERFORM private.support_require_admin();IF _page IS NULL OR _page<1 OR _page>10000 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT COALESCE(jsonb_agg(r ORDER BY r."createdAt" DESC,r.id),'[]'::jsonb) INTO result FROM (SELECT r.id,r.question_id AS "questionId",r.answer_id AS "answerId",r.reason,r.status,r.created_at AS "createdAt",q.revision,q.visibility,q.deleted_at IS NOT NULL AS deleted,CASE WHEN r.answer_id IS NULL THEN q.hidden ELSE a.hidden END AS hidden FROM private.qna_reports r JOIN private.qna_questions q ON q.id=r.question_id LEFT JOIN private.qna_answers a ON a.id=r.answer_id ORDER BY r.created_at DESC,r.id LIMIT 20 OFFSET (_page-1)*20) r;
 RETURN jsonb_build_object('items',result,'total',(SELECT count(*) FROM private.qna_reports),'page',_page,'size',20);END $$;
CREATE FUNCTION public.qna_admin_inspect(_question_id uuid,_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.qna_questions;BEGIN PERFORM private.support_require_admin();IF _reason IS NULL OR char_length(btrim(_reason,E' \t\n\r')) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM private.qna_reports WHERE question_id=q.id) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 INSERT INTO private.qna_audit(actor_id,question_id,action,reason) VALUES(auth.uid(),q.id,'inspect',btrim(_reason));
 RETURN private.qna_detail(q,true)||jsonb_build_object('reportedItems',(SELECT jsonb_agg(jsonb_build_object('id',id,'text',reported_text) ORDER BY created_at,id) FROM private.qna_reports WHERE question_id=q.id));END $$;
CREATE FUNCTION public.qna_moderate(_report_id uuid,_hidden boolean,_reason text,_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r private.qna_reports; q private.qna_questions; payload jsonb; cached jsonb;
BEGIN PERFORM private.support_require_admin();IF _hidden IS NULL OR _reason IS NULL OR char_length(btrim(_reason,E' \t\n\r')) NOT BETWEEN 5 AND 500 OR _revision IS NULL THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 payload:=jsonb_build_array(_report_id,_hidden,btrim(_reason),_revision);cached:=private.support_cached_request(_request_id,'qna_moderate',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO r FROM private.qna_reports WHERE id=_report_id;IF NOT FOUND THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=r.question_id FOR UPDATE;
 IF q.revision<>_revision THEN RAISE EXCEPTION 'QNA_CONFLICT';END IF;
 IF q.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF r.answer_id IS NOT NULL THEN UPDATE private.qna_answers SET hidden=_hidden WHERE id=r.answer_id;ELSE UPDATE private.qna_questions SET hidden=_hidden WHERE id=q.id;END IF;
 UPDATE private.qna_questions SET revision=revision+1,updated_at=now() WHERE id=q.id;
 UPDATE private.qna_reports SET status='resolved' WHERE id=r.id;
 INSERT INTO private.qna_audit(actor_id,question_id,answer_id,action,reason) VALUES(auth.uid(),q.id,r.answer_id,CASE WHEN _hidden THEN 'hide' ELSE 'restore' END,btrim(_reason));
 RETURN private.support_finish_request(_request_id,'qna_moderate',payload,jsonb_build_object('hidden',_hidden));END $$;
REVOKE ALL ON FUNCTION private.qna_visible(private.qna_questions),private.qna_question_json(private.qna_questions),private.qna_detail(private.qna_questions,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.qna_list(text,text,text,text,text,integer),public.qna_get(uuid),public.qna_counselors(),public.qna_save(uuid,text,text,text,jsonb,text,uuid,boolean,boolean,integer,uuid),public.qna_answer(uuid,integer,text,uuid),public.qna_set_status(uuid,text,integer,uuid),public.qna_react(uuid,boolean),public.qna_report(uuid,uuid,text,uuid),public.qna_admin_reports(integer),public.qna_admin_inspect(uuid,text),public.qna_moderate(uuid,boolean,text,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.qna_list(text,text,text,text,text,integer),public.qna_get(uuid),public.qna_counselors() TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.qna_save(uuid,text,text,text,jsonb,text,uuid,boolean,boolean,integer,uuid),public.qna_answer(uuid,integer,text,uuid),public.qna_set_status(uuid,text,integer,uuid),public.qna_react(uuid,boolean),public.qna_report(uuid,uuid,text,uuid),public.qna_admin_reports(integer),public.qna_admin_inspect(uuid,text),public.qna_moderate(uuid,boolean,text,integer,uuid) TO authenticated;
COMMIT;
