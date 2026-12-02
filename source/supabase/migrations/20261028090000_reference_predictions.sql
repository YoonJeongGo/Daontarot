-- Counselor forecasts use immutable first-publication snapshots; no outcome certification.
-- Shared discussion mechanics reuse the existing support request/role guards.
BEGIN;
CREATE TABLE private.intent_posts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('prediction','wish')),
 owner_id uuid NOT NULL REFERENCES auth.users(id), alias_id uuid NOT NULL DEFAULT gen_random_uuid(),
 counselor_id uuid REFERENCES public.tarotists(id), title text NOT NULL, body text NOT NULL,
 topic text NOT NULL CHECK(topic IN ('life','love','career','money','society')), visibility text NOT NULL CHECK(visibility IN ('public','private')),
 target_date date, revision integer NOT NULL DEFAULT 1, published_at timestamptz, first_published_at timestamptz,
 hidden boolean NOT NULL DEFAULT false, deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(char_length(title) BETWEEN 1 AND 160), CHECK(char_length(body) BETWEEN 1 AND 5000),
 CHECK(kind<>'prediction' OR (visibility='public' AND target_date IS NOT NULL AND counselor_id IS NOT NULL))
);
CREATE TABLE private.intent_versions (
 post_id uuid NOT NULL REFERENCES private.intent_posts(id), revision integer NOT NULL, title text NOT NULL,body text NOT NULL,
 topic text NOT NULL,visibility text NOT NULL,target_date date, published_at timestamptz NOT NULL, PRIMARY KEY(post_id,revision)
);
CREATE TABLE private.intent_comments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid NOT NULL REFERENCES private.intent_posts(id),owner_id uuid NOT NULL REFERENCES auth.users(id),
 alias_id uuid NOT NULL DEFAULT gen_random_uuid(),parent_id uuid REFERENCES private.intent_comments(id),body text NOT NULL CHECK(char_length(body)<=2000),
 revision integer NOT NULL DEFAULT 1,hidden boolean NOT NULL DEFAULT false,deleted_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.intent_reactions (
 actor_id uuid NOT NULL REFERENCES auth.users(id),post_id uuid NOT NULL REFERENCES private.intent_posts(id),target_kind text NOT NULL CHECK(target_kind IN ('post','comment')),
 target_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,target_kind,target_id)
);
CREATE TABLE private.intent_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),reporter_id uuid NOT NULL REFERENCES auth.users(id),post_id uuid NOT NULL REFERENCES private.intent_posts(id),
 target_kind text NOT NULL CHECK(target_kind IN ('post','comment')),target_id uuid NOT NULL,reason text NOT NULL CHECK(reason IN ('privacy','abuse','spam','other')),
 detail text NOT NULL CHECK(char_length(detail) BETWEEN 5 AND 500),reported_text text NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),revision integer NOT NULL DEFAULT 1,resolution text,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(reporter_id,target_kind,target_id)
);
CREATE TABLE private.intent_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor_id uuid NOT NULL REFERENCES auth.users(id),post_id uuid NOT NULL REFERENCES private.intent_posts(id),
 target_id uuid,action text NOT NULL,reason text,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.intent_posts(kind,created_at DESC,id);
CREATE INDEX ON private.intent_posts(owner_id,created_at DESC,id);
CREATE INDEX ON private.intent_comments(post_id,created_at,id);
CREATE INDEX ON private.intent_reports(status,created_at,id);
ALTER TABLE private.intent_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.intent_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.intent_posts,private.intent_versions,private.intent_comments,private.intent_reactions,private.intent_reports,private.intent_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.intent_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.intent_enabled(_kind text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.play_catalog WHERE key=CASE _kind WHEN 'prediction' THEN 'predictions' WHEN 'wish' THEN 'wishes' END AND enabled AND availability='ready')
$$;
CREATE FUNCTION private.intent_visible(_p private.intent_posts) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(_p.deleted_at IS NULL AND NOT _p.hidden AND _p.published_at IS NOT NULL AND
 (_p.visibility='public' OR _p.owner_id=auth.uid()) AND
 (_p.kind<>'prediction' OR EXISTS(SELECT 1 FROM public.tarotists WHERE id=_p.counselor_id AND is_active)),false)
$$;
CREATE FUNCTION private.intent_comment_visible(_c private.intent_comments) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT _c.deleted_at IS NULL AND NOT _c.hidden AND EXISTS(SELECT 1 FROM private.intent_posts p WHERE p.id=_c.post_id AND private.intent_visible(p)) AND
 (_c.parent_id IS NULL OR EXISTS(SELECT 1 FROM private.intent_comments parent WHERE parent.id=_c.parent_id AND parent.post_id=_c.post_id AND parent.parent_id IS NULL AND NOT parent.hidden AND parent.deleted_at IS NULL))
$$;
CREATE FUNCTION private.intent_post_json(_p private.intent_posts) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_p.id,'kind',_p.kind,'title',_p.title,'body',_p.body,'topic',_p.topic,'visibility',_p.visibility,'targetDate',_p.target_date,
 'createdAt',_p.created_at,'publishedAt',_p.published_at,'firstPublishedAt',_p.first_published_at,'revision',_p.revision,'hidden',_p.hidden,
 'canEdit',COALESCE(_p.owner_id=auth.uid(),false),'contentLocked',_p.first_published_at IS NOT NULL,'counselorId',_p.counselor_id,
 'alias',CASE WHEN _p.kind='prediction' THEN (SELECT name FROM public.tarotists WHERE id=_p.counselor_id) ELSE '회원 '||left(replace(_p.alias_id::text,'-',''),6) END,
 'commentCount',(SELECT count(*) FROM private.intent_comments c WHERE c.post_id=_p.id AND private.intent_comment_visible(c)),
 'reactionCount',(SELECT count(*) FROM private.intent_reactions WHERE post_id=_p.id AND target_kind='post' AND target_id=_p.id),
 'liked',EXISTS(SELECT 1 FROM private.intent_reactions WHERE actor_id=auth.uid() AND target_kind='post' AND target_id=_p.id))
$$;
CREATE FUNCTION public.intent_context(_kind text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF _kind IS NULL OR _kind NOT IN ('prediction','wish') THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 RETURN jsonb_build_object('enabled',private.intent_enabled(_kind),'canWrite',auth.uid() IS NOT NULL AND private.intent_enabled(_kind) AND
 (_kind='wish' OR EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=auth.uid() AND is_active)));
END $$;
CREATE FUNCTION public.intent_list(_kind text,_scope text DEFAULT 'all',_topic text DEFAULT 'all',_period text DEFAULT 'all',_query text DEFAULT '',_page integer DEFAULT 1,_sort text DEFAULT 'latest') RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb; total integer;
BEGIN
 IF _kind IS NULL OR _kind NOT IN ('prediction','wish') OR _scope IS NULL OR _scope NOT IN ('all','mine','participated') OR _topic IS NULL OR _topic NOT IN ('all','life','love','career','money','society') OR _period IS NULL OR _period NOT IN ('all','future','past') OR _sort IS NULL OR _sort NOT IN ('latest','popular','target') OR _query IS NULL OR char_length(_query)>80 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 IF _scope<>'all' THEN PERFORM private.support_require_user();END IF;
 WITH selected AS (SELECT p.* FROM private.intent_posts p WHERE p.kind=_kind AND p.deleted_at IS NULL AND
 CASE WHEN _scope='mine' THEN p.owner_id=auth.uid() ELSE private.intent_visible(p) AND private.intent_enabled(_kind) END AND
 (_scope<>'participated' OR EXISTS(SELECT 1 FROM private.intent_reactions r WHERE r.actor_id=auth.uid() AND r.post_id=p.id)) AND
 (_topic='all' OR p.topic=_topic) AND (_period='all' OR (_period='past' AND p.target_date<(now() AT TIME ZONE 'Asia/Seoul')::date) OR (_period='future' AND p.target_date>=(now() AT TIME ZONE 'Asia/Seoul')::date)) AND
 (btrim(_query)='' OR strpos(lower(p.title||E'\n'||p.body),lower(btrim(_query)))>0)), ranked AS(SELECT s.*,(SELECT count(*) FROM private.intent_reactions r WHERE r.post_id=s.id AND r.target_kind='post') score FROM selected s),
 paged AS (SELECT * FROM ranked ORDER BY CASE WHEN _sort='popular' THEN score END DESC,CASE WHEN _sort='target' THEN target_date END ASC,created_at DESC,id LIMIT 10 OFFSET (_page-1)*10)
 SELECT (SELECT count(*) FROM selected),COALESCE(jsonb_agg(private.intent_post_json((SELECT p FROM private.intent_posts p WHERE p.id=x.id)) ORDER BY CASE WHEN _sort='popular' THEN x.score END DESC,CASE WHEN _sort='target' THEN x.target_date END ASC,x.created_at DESC,x.id),'[]') INTO total,items FROM paged x;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',10);
END $$;
CREATE FUNCTION public.intent_get(_id uuid,_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p private.intent_posts; comments jsonb; versions jsonb; total integer; own boolean;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 SELECT * INTO p FROM private.intent_posts WHERE id=_id;own:=COALESCE(p.owner_id=auth.uid(),false);
 IF NOT FOUND OR p.deleted_at IS NOT NULL OR (NOT own AND (NOT private.intent_visible(p) OR NOT private.intent_enabled(p.kind))) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
 SELECT count(*) INTO total FROM private.intent_comments c WHERE c.post_id=p.id AND private.intent_comment_visible(c);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'body',c.body,'revision',c.revision,'createdAt',c.created_at,'canEdit',COALESCE(c.owner_id=auth.uid(),false),
 'alias',CASE WHEN c.owner_id=p.owner_id THEN '글쓴이' ELSE '회원 '||left(replace(c.alias_id::text,'-',''),6) END,
 'reactionCount',(SELECT count(*) FROM private.intent_reactions WHERE target_kind='comment' AND target_id=c.id),'liked',EXISTS(SELECT 1 FROM private.intent_reactions WHERE actor_id=auth.uid() AND target_kind='comment' AND target_id=c.id)) ORDER BY c.created_at,c.id),'[]') INTO comments
 FROM (SELECT * FROM private.intent_comments v WHERE v.post_id=p.id AND private.intent_comment_visible(v) ORDER BY created_at,id LIMIT 20 OFFSET (_page-1)*20)c;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('revision',v.revision,'title',v.title,'body',v.body,'targetDate',v.target_date,'publishedAt',v.published_at) ORDER BY v.revision),'[]') INTO versions FROM private.intent_versions v WHERE post_id=p.id;
 RETURN jsonb_build_object('post',private.intent_post_json(p),'comments',comments,'versions',versions,'total',total,'page',_page,'size',20,'canInteract',auth.uid() IS NOT NULL AND private.intent_visible(p) AND private.intent_enabled(p.kind));
END $$;
CREATE FUNCTION public.intent_save(_id uuid,_kind text,_title text,_body text,_topic text,_visibility text,_target_date date,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.intent_posts;counselor uuid;payload jsonb;cached jsonb;
BEGIN
 IF _kind IS NULL OR _kind NOT IN ('prediction','wish') OR _title IS NULL OR _body IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 160 OR char_length(btrim(_body)) NOT BETWEEN 1 AND 5000 OR _title !~ '[^[:space:]]' OR _body !~ '[^[:space:]]' OR _topic IS NULL OR _topic NOT IN ('life','love','career','money','society') OR _visibility IS NULL OR _visibility NOT IN ('public','private') OR _expected_revision IS NULL OR _expected_revision<0 OR (_kind='prediction' AND (_visibility<>'public' OR _target_date IS NULL)) OR (_kind='wish' AND _target_date IS NOT NULL) THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 IF NOT private.intent_enabled(_kind) THEN RAISE EXCEPTION 'INTENT_UNAVAILABLE';END IF;
 IF _kind='prediction' THEN SELECT id INTO counselor FROM public.tarotists WHERE user_id=actor AND is_active ORDER BY id LIMIT 1;IF counselor IS NULL THEN RAISE EXCEPTION 'INTENT_COUNSELOR_REQUIRED';END IF;END IF;
 payload:=jsonb_build_array(_id,_kind,btrim(_title),btrim(_body),_topic,_visibility,_target_date,_expected_revision);cached:=private.support_cached_request(_request_id,'intent_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('intent-write:'||actor::text,0));
 IF _id IS NULL THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
  IF (SELECT count(*) FROM private.intent_posts WHERE owner_id=actor AND created_at>now()-interval '24 hours')>=10 THEN RAISE EXCEPTION 'INTENT_RATE_LIMIT';END IF;
  INSERT INTO private.intent_posts(kind,owner_id,counselor_id,title,body,topic,visibility,target_date) VALUES(_kind,actor,counselor,btrim(_title),btrim(_body),_topic,_visibility,_target_date) RETURNING * INTO p;
 ELSE
  SELECT * INTO p FROM private.intent_posts WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INTENT_FORBIDDEN';END IF;
  IF p.kind<>_kind OR p.revision<>_expected_revision THEN RAISE EXCEPTION 'INTENT_CONFLICT';END IF;
  IF p.first_published_at IS NOT NULL THEN RAISE EXCEPTION 'INTENT_CONTENT_LOCKED';END IF;
  UPDATE private.intent_posts SET title=btrim(_title),body=btrim(_body),topic=_topic,visibility=_visibility,target_date=_target_date,revision=revision+1,updated_at=now() WHERE id=p.id RETURNING * INTO p;
 END IF;
 INSERT INTO private.intent_audit(actor_id,post_id,target_id,action) VALUES(actor,p.id,p.id,'draft_save');
 RETURN private.support_finish_request(_request_id,'intent_save',payload,jsonb_build_object('id',p.id,'revision',p.revision));
END $$;
CREATE FUNCTION public.intent_publish(_id uuid,_action text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.intent_posts;payload jsonb;cached jsonb;
BEGIN
 IF _action IS NULL OR _action NOT IN ('publish','unpublish','delete') OR _expected_revision IS NULL THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 payload:=jsonb_build_array(_id,_action,_expected_revision);cached:=private.support_cached_request(_request_id,'intent_publish',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO p FROM private.intent_posts WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'INTENT_FORBIDDEN';END IF;IF p.revision<>_expected_revision THEN RAISE EXCEPTION 'INTENT_CONFLICT';END IF;
 IF _action='publish' THEN
  IF NOT private.intent_enabled(p.kind) OR p.hidden THEN RAISE EXCEPTION 'INTENT_UNAVAILABLE';END IF;
  IF p.kind='prediction' AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=p.counselor_id AND user_id=actor AND is_active) THEN RAISE EXCEPTION 'INTENT_COUNSELOR_REQUIRED';END IF;
  IF p.kind='prediction' AND p.first_published_at IS NULL AND p.target_date<=(now() AT TIME ZONE 'Asia/Seoul')::date THEN RAISE EXCEPTION 'INTENT_FUTURE_REQUIRED';END IF;
  IF p.first_published_at IS NULL THEN INSERT INTO private.intent_versions(post_id,revision,title,body,topic,visibility,target_date,published_at) VALUES(p.id,p.revision,p.title,p.body,p.topic,p.visibility,p.target_date,now());END IF;
 END IF;
 UPDATE private.intent_posts SET published_at=CASE WHEN _action='publish' THEN COALESCE(published_at,now()) END,
 first_published_at=CASE WHEN _action='publish' THEN COALESCE(first_published_at,now()) ELSE first_published_at END,
 deleted_at=CASE WHEN _action='delete' THEN now() END,revision=revision+1,updated_at=now() WHERE id=p.id RETURNING * INTO p;
 INSERT INTO private.intent_audit(actor_id,post_id,target_id,action) VALUES(actor,p.id,p.id,_action);
 RETURN private.support_finish_request(_request_id,'intent_publish',payload,jsonb_build_object('id',p.id,'revision',p.revision,'action',_action));
END $$;
CREATE FUNCTION public.intent_comment(_post_id uuid,_id uuid,_parent_id uuid,_body text,_delete boolean,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.intent_posts;c private.intent_comments;payload jsonb;cached jsonb;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body))>2000 OR _delete IS NULL OR (NOT _delete AND _body !~ '[^[:space:]]') OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_id,_parent_id,btrim(_body),_delete,_expected_revision);cached:=private.support_cached_request(_request_id,'intent_comment',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('intent-comment:'||actor::text,0));
 SELECT * INTO p FROM private.intent_posts WHERE id=_post_id FOR UPDATE;
 IF NOT FOUND OR (NOT _delete AND (NOT private.intent_visible(p) OR NOT private.intent_enabled(p.kind))) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
 IF _id IS NULL THEN
  IF _delete OR _expected_revision<>0 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
  IF _parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.intent_comments parent WHERE parent.id=_parent_id AND parent.post_id=p.id AND parent.parent_id IS NULL AND private.intent_comment_visible(parent)) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
  IF (SELECT count(*) FROM private.intent_comments WHERE owner_id=actor AND created_at>now()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'INTENT_RATE_LIMIT';END IF;
  INSERT INTO private.intent_comments(post_id,owner_id,parent_id,body) VALUES(p.id,actor,_parent_id,btrim(_body)) RETURNING * INTO c;
 ELSE
  SELECT * INTO c FROM private.intent_comments WHERE id=_id AND post_id=p.id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INTENT_FORBIDDEN';END IF;IF c.revision<>_expected_revision OR c.parent_id IS DISTINCT FROM _parent_id THEN RAISE EXCEPTION 'INTENT_CONFLICT';END IF;
  IF NOT _delete AND NOT private.intent_comment_visible(c) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
  UPDATE private.intent_comments SET body=CASE WHEN _delete THEN '' ELSE btrim(_body) END,deleted_at=CASE WHEN _delete THEN now() END,revision=revision+1 WHERE id=c.id RETURNING * INTO c;
 END IF;
 INSERT INTO private.intent_audit(actor_id,post_id,target_id,action) VALUES(actor,p.id,c.id,CASE WHEN _delete THEN 'comment_delete' ELSE 'comment_save' END);
 RETURN private.support_finish_request(_request_id,'intent_comment',payload,jsonb_build_object('id',c.id,'revision',c.revision));
END $$;
CREATE FUNCTION public.intent_react(_post_id uuid,_target_kind text,_target_id uuid,_liked boolean,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.intent_posts;payload jsonb;cached jsonb;
BEGIN
 IF _target_kind IS NULL OR _target_kind NOT IN ('post','comment') OR _liked IS NULL THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_target_kind,_target_id,_liked);cached:=private.support_cached_request(_request_id,'intent_react',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO p FROM private.intent_posts WHERE id=_post_id FOR UPDATE;
 IF NOT FOUND OR NOT private.intent_visible(p) OR NOT private.intent_enabled(p.kind) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
 IF (_target_kind='post' AND _target_id IS DISTINCT FROM p.id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.intent_comments c WHERE c.id=_target_id AND c.post_id=p.id AND private.intent_comment_visible(c))) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
 IF _liked THEN INSERT INTO private.intent_reactions(actor_id,post_id,target_kind,target_id) VALUES(actor,p.id,_target_kind,_target_id) ON CONFLICT DO NOTHING;
 ELSE DELETE FROM private.intent_reactions WHERE actor_id=actor AND target_kind=_target_kind AND target_id=_target_id;END IF;
 RETURN private.support_finish_request(_request_id,'intent_react',payload,jsonb_build_object('liked',_liked));
END $$;
CREATE FUNCTION public.intent_report(_post_id uuid,_target_kind text,_target_id uuid,_reason text,_detail text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();p private.intent_posts;r private.intent_reports;content text;payload jsonb;cached jsonb;
BEGIN
 IF _target_kind IS NULL OR _target_kind NOT IN ('post','comment') OR _reason IS NULL OR _reason NOT IN ('privacy','abuse','spam','other') OR _detail IS NULL OR char_length(btrim(_detail)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_target_kind,_target_id,_reason,btrim(_detail));cached:=private.support_cached_request(_request_id,'intent_report',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('intent-report:'||actor::text,0));SELECT * INTO p FROM private.intent_posts WHERE id=_post_id FOR UPDATE;
 IF NOT FOUND OR p.visibility<>'public' OR NOT private.intent_visible(p) OR NOT private.intent_enabled(p.kind) THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
 IF _target_kind='post' THEN IF _target_id IS DISTINCT FROM p.id THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;content:=p.title||E'\n'||p.body;
 ELSE SELECT c.body INTO content FROM private.intent_comments c WHERE c.id=_target_id AND c.post_id=p.id AND private.intent_comment_visible(c);IF NOT FOUND THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;END IF;
 SELECT * INTO r FROM private.intent_reports WHERE reporter_id=actor AND target_kind=_target_kind AND target_id=_target_id;
 IF FOUND THEN RETURN private.support_finish_request(_request_id,'intent_report',payload,jsonb_build_object('id',r.id,'duplicate',true));END IF;
 IF (SELECT count(*) FROM private.intent_reports WHERE reporter_id=actor AND created_at>now()-interval '24 hours')>=5 THEN RAISE EXCEPTION 'INTENT_RATE_LIMIT';END IF;
 INSERT INTO private.intent_reports(reporter_id,post_id,target_kind,target_id,reason,detail,reported_text) VALUES(actor,p.id,_target_kind,_target_id,_reason,btrim(_detail),content) RETURNING * INTO r;
 RETURN private.support_finish_request(_request_id,'intent_report',payload,jsonb_build_object('id',r.id,'duplicate',false));
END $$;
CREATE FUNCTION public.intent_reports(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;total integer;
BEGIN
 PERFORM private.support_require_admin();IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 SELECT count(*) INTO total FROM private.intent_reports;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'postId',r.post_id,'kind',p.kind,'targetKind',r.target_kind,'targetId',r.target_id,'reason',r.reason,'detail',r.detail,'reportedText',r.reported_text,'status',r.status,'revision',r.revision,'resolution',r.resolution,
 'targetRevision',CASE WHEN r.target_kind='post' THEN p.revision ELSE c.revision END,'hidden',CASE WHEN r.target_kind='post' THEN p.hidden ELSE c.hidden END) ORDER BY r.created_at DESC,r.id),'[]') INTO items
 FROM(SELECT * FROM private.intent_reports ORDER BY created_at DESC,id LIMIT 10 OFFSET (_page-1)*10)r JOIN private.intent_posts p ON p.id=r.post_id LEFT JOIN private.intent_comments c ON c.id=r.target_id AND r.target_kind='comment';
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',10);
END $$;
CREATE FUNCTION public.intent_moderate(_id uuid,_hidden boolean,_reason text,_expected_revision integer,_target_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin();r private.intent_reports;p private.intent_posts;c private.intent_comments;payload jsonb;cached jsonb;
BEGIN
 IF _hidden IS NULL OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 OR _expected_revision IS NULL OR _target_revision IS NULL THEN RAISE EXCEPTION 'INTENT_INVALID';END IF;
 payload:=jsonb_build_array(_id,_hidden,btrim(_reason),_expected_revision,_target_revision);cached:=private.support_cached_request(_request_id,'intent_moderate',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO r FROM private.intent_reports WHERE id=_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'INTENT_NOT_FOUND';END IF;
 SELECT * INTO p FROM private.intent_posts WHERE id=r.post_id FOR UPDATE;IF r.revision<>_expected_revision THEN RAISE EXCEPTION 'INTENT_CONFLICT';END IF;
 IF r.target_kind='post' THEN IF p.revision<>_target_revision THEN RAISE EXCEPTION 'INTENT_CONFLICT';END IF;UPDATE private.intent_posts SET hidden=_hidden,revision=revision+1 WHERE id=p.id;
 ELSE SELECT * INTO c FROM private.intent_comments WHERE id=r.target_id FOR UPDATE;IF c.revision<>_target_revision THEN RAISE EXCEPTION 'INTENT_CONFLICT';END IF;UPDATE private.intent_comments SET hidden=_hidden,revision=revision+1 WHERE id=c.id;END IF;
 UPDATE private.intent_reports SET status='resolved',revision=revision+1,resolution=btrim(_reason) WHERE id=r.id;
 INSERT INTO private.intent_audit(actor_id,post_id,target_id,action,reason) VALUES(actor,p.id,r.target_id,CASE WHEN _hidden THEN 'moderate_hide' ELSE 'moderate_restore' END,btrim(_reason));
 RETURN private.support_finish_request(_request_id,'intent_moderate',payload,jsonb_build_object('hidden',_hidden));
END $$;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT p.oid::regprocedure AS fn,p.proname,n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN('private','public') AND p.proname LIKE 'intent_%' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',r.fn);
 IF r.nspname='public' THEN
 EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated',r.fn);
 IF r.proname IN('intent_context','intent_list','intent_get') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon',r.fn);END IF;
 END IF;
 END LOOP;
END $$;
ALTER TABLE private.play_catalog DROP CONSTRAINT play_catalog_engine_check;
ALTER TABLE private.play_catalog ADD CONSTRAINT play_catalog_engine_check CHECK(engine IN ('2048','tower','choice','questions','unavailable','predictions','wishes'));
UPDATE private.play_catalog SET engine='predictions',availability='ready',enabled=true,visible=true,revision=revision+1 WHERE key='predictions';
COMMIT;
