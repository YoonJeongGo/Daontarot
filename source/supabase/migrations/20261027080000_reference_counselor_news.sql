-- Counselor news, distinct from service notices and customer support.
-- No external notifications. Explicit publication snapshots and caller authorization.
BEGIN;
CREATE TABLE private.counselor_news (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), counselor_id uuid NOT NULL REFERENCES public.tarotists(id),
 author_id uuid NOT NULL REFERENCES auth.users(id), title text NOT NULL, body text NOT NULL,
 revision integer NOT NULL DEFAULT 1, publication_revision integer NOT NULL DEFAULT 0,
 published_title text, published_body text, published_at timestamptz,
 hidden boolean NOT NULL DEFAULT false, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(char_length(title)<=160 AND char_length(body)<=10000)
);
CREATE TABLE private.news_comments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid NOT NULL REFERENCES private.counselor_news(id),
 author_id uuid NOT NULL REFERENCES auth.users(id), body text NOT NULL CHECK(char_length(body)<=2000),
 revision integer NOT NULL DEFAULT 1, hidden boolean NOT NULL DEFAULT false, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.news_reactions (
 actor_id uuid NOT NULL REFERENCES auth.users(id), post_id uuid NOT NULL REFERENCES private.counselor_news(id),
 target_kind text NOT NULL CHECK(target_kind IN ('post','comment')), target_id uuid NOT NULL,
 PRIMARY KEY(actor_id,target_kind,target_id)
);
CREATE TABLE private.news_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES auth.users(id),
 post_id uuid NOT NULL REFERENCES private.counselor_news(id), target_kind text NOT NULL CHECK(target_kind IN ('post','comment')),
 target_id uuid NOT NULL, reason text NOT NULL CHECK(reason IN ('privacy','abuse','spam','other')), detail text NOT NULL,
 reported_text text NOT NULL CHECK(char_length(reported_text)<=12000),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')), revision integer NOT NULL DEFAULT 1,
 resolution text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(reporter_id,target_kind,target_id)
);
CREATE TABLE private.news_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL REFERENCES auth.users(id),
 post_id uuid NOT NULL REFERENCES private.counselor_news(id), target_id uuid NOT NULL,
 action text NOT NULL, reason text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.counselor_news(counselor_id,created_at DESC,id);
CREATE INDEX ON private.news_comments(post_id,created_at,id);
CREATE INDEX ON private.news_reports(status,created_at,id);
ALTER TABLE private.counselor_news ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.news_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.news_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.news_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.news_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_news,private.news_comments,private.news_reactions,private.news_reports,private.news_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.news_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.news_visible(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.counselor_news n JOIN public.tarotists t ON t.id=n.counselor_id WHERE n.id=_id AND n.deleted_at IS NULL AND NOT n.hidden AND n.published_at IS NOT NULL AND t.is_active)
$$;
CREATE FUNCTION private.news_manage(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM private.counselor_news n WHERE n.id=_id AND n.deleted_at IS NULL AND (private.owns_tarotist(n.counselor_id,auth.uid()) OR private.has_role(auth.uid(),'admin')))
$$;
CREATE FUNCTION private.news_json(_row private.counselor_news,_manage boolean) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('id',_row.id,'counselorId',_row.counselor_id,'counselorName',(SELECT name FROM public.tarotists WHERE id=_row.counselor_id),
 'title',CASE WHEN _manage THEN _row.title ELSE _row.published_title END,'body',CASE WHEN _manage THEN _row.body ELSE _row.published_body END,
 'createdAt',_row.created_at,'publishedAt',_row.published_at,
 'reactionCount',(SELECT count(*) FROM private.news_reactions WHERE target_kind='post' AND target_id=_row.id),
 'liked',EXISTS(SELECT 1 FROM private.news_reactions WHERE target_kind='post' AND target_id=_row.id AND actor_id=auth.uid()),
 'commentCount',(SELECT count(*) FROM private.news_comments WHERE post_id=_row.id AND deleted_at IS NULL AND NOT hidden)) ||
 CASE WHEN _manage THEN jsonb_build_object('revision',_row.revision,'publicationRevision',_row.publication_revision,'hidden',_row.hidden,'published',_row.published_at IS NOT NULL) ELSE '{}'::jsonb END
$$;
CREATE FUNCTION public.news_list_posts(_query text DEFAULT '',_page integer DEFAULT 1,_manage boolean DEFAULT false,_counselor_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE items jsonb; total integer;
BEGIN
 IF _query IS NULL OR char_length(_query)>80 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _manage IS NULL THEN RAISE EXCEPTION 'NEWS_INVALID'; END IF;
 IF _manage AND (auth.uid() IS NULL OR NOT(private.has_role(auth.uid(),'admin') OR EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=auth.uid()))) THEN RAISE EXCEPTION 'NEWS_FORBIDDEN'; END IF;
 SELECT count(*) INTO total FROM private.counselor_news n WHERE (_counselor_id IS NULL OR n.counselor_id=_counselor_id) AND
 CASE WHEN _manage THEN private.news_manage(n.id) AND n.title ILIKE '%'||_query||'%' ELSE private.news_visible(n.id) AND n.published_title ILIKE '%'||_query||'%' END;
 SELECT COALESCE(jsonb_agg(private.news_json(n,_manage) ORDER BY n.created_at DESC,n.id),'[]') INTO items FROM (
 SELECT * FROM private.counselor_news n WHERE (_counselor_id IS NULL OR n.counselor_id=_counselor_id) AND
 CASE WHEN _manage THEN private.news_manage(n.id) AND n.title ILIKE '%'||_query||'%' ELSE private.news_visible(n.id) AND n.published_title ILIKE '%'||_query||'%' END ORDER BY n.created_at DESC,n.id LIMIT 10 OFFSET (_page-1)*10) n;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',10);
END $$;
CREATE FUNCTION public.news_get_post(_post_id uuid,_page integer DEFAULT 1,_manage boolean DEFAULT false) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE n private.counselor_news; comments jsonb;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _manage IS NULL THEN RAISE EXCEPTION 'NEWS_INVALID'; END IF;
 IF (CASE WHEN _manage THEN NOT private.news_manage(_post_id) ELSE NOT private.news_visible(_post_id) END) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND'; END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'body',c.body,'alias','회원 '||left(replace(c.id::text,'-',''),6),
 'createdAt',c.created_at,'revision',c.revision,'canEdit',c.author_id=auth.uid(),'hidden',c.hidden,
 'reactionCount',(SELECT count(*) FROM private.news_reactions WHERE target_kind='comment' AND target_id=c.id),
 'liked',EXISTS(SELECT 1 FROM private.news_reactions WHERE target_kind='comment' AND target_id=c.id AND actor_id=auth.uid())) ORDER BY c.created_at,c.id),'[]') INTO comments
 FROM (SELECT * FROM private.news_comments WHERE post_id=_post_id AND deleted_at IS NULL AND NOT hidden ORDER BY created_at,id LIMIT 20 OFFSET (_page-1)*20) c;
 RETURN jsonb_build_object('post',private.news_json(n,_manage),'comments',comments,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.news_save_post(_post_id uuid,_counselor_id uuid,_title text,_body text,_expected_revision integer,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; n private.counselor_news;
BEGIN
 IF _title IS NULL OR _body IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 160 OR char_length(btrim(_body)) NOT BETWEEN 1 AND 10000 OR _title !~ '[^[:space:]]' OR _body !~ '[^[:space:]]' OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'NEWS_INVALID'; END IF;
 payload:=jsonb_build_array(_post_id,_counselor_id,btrim(_title),btrim(_body),_expected_revision);cached:=private.support_cached_request(_request_id,'news_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('news-author:'||actor::text,0));
 IF _post_id IS NULL THEN
  IF _expected_revision<>0 OR NOT private.owns_tarotist(_counselor_id,actor) THEN RAISE EXCEPTION 'NEWS_FORBIDDEN'; END IF;
  IF (SELECT count(*) FROM private.counselor_news WHERE author_id=actor AND created_at>now()-interval '24 hours')>=10 THEN RAISE EXCEPTION 'NEWS_RATE_LIMIT';END IF;
  INSERT INTO private.counselor_news(counselor_id,author_id,title,body) VALUES(_counselor_id,actor,btrim(_title),btrim(_body)) RETURNING * INTO n;
 ELSE
  IF NOT private.news_manage(_post_id) THEN RAISE EXCEPTION 'NEWS_FORBIDDEN';END IF;
  SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
  IF n.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
  IF NOT private.owns_tarotist(n.counselor_id,actor) THEN RAISE EXCEPTION 'NEWS_FORBIDDEN';END IF;
  IF n.revision<>_expected_revision OR n.counselor_id IS DISTINCT FROM _counselor_id THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
  UPDATE private.counselor_news SET title=btrim(_title),body=btrim(_body),revision=revision+1,updated_at=now() WHERE id=_post_id RETURNING * INTO n;
 END IF;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,n.id,n.id,'save');
 RETURN private.support_finish_request(_request_id,'news_save',payload,private.news_json(n,true));
END $$;
CREATE FUNCTION public.news_set_publication(_post_id uuid,_action text,_expected_revision integer,_publication_revision integer,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; n private.counselor_news;
BEGIN
 IF _action IS NULL OR _action NOT IN ('publish','unpublish','delete') OR _expected_revision IS NULL OR _publication_revision IS NULL THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_action,_expected_revision,_publication_revision);cached:=private.support_cached_request(_request_id,'news_publication',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 IF NOT private.news_manage(_post_id) THEN RAISE EXCEPTION 'NEWS_FORBIDDEN';END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 IF n.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF NOT private.owns_tarotist(n.counselor_id,actor) THEN RAISE EXCEPTION 'NEWS_FORBIDDEN';END IF;
 IF n.revision<>_expected_revision OR n.publication_revision<>_publication_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
 IF _action='publish' AND (n.hidden OR NOT EXISTS(SELECT 1 FROM public.tarotists WHERE id=n.counselor_id AND is_active)) THEN RAISE EXCEPTION 'NEWS_PUBLICATION_BLOCKED';END IF;
 UPDATE private.counselor_news SET published_title=CASE WHEN _action='publish' THEN title END,published_body=CASE WHEN _action='publish' THEN body END,
 published_at=CASE WHEN _action='publish' THEN now() END,publication_revision=publication_revision+1,
 deleted_at=CASE WHEN _action='delete' THEN now() END,updated_at=now() WHERE id=_post_id RETURNING * INTO n;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,n.id,n.id,_action);
 RETURN private.support_finish_request(_request_id,'news_publication',payload,jsonb_build_object('postId',n.id,'action',_action));
END $$;
CREATE FUNCTION public.news_save_comment(_post_id uuid,_comment_id uuid,_body text,_expected_revision integer,_delete boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; c private.news_comments; n private.counselor_news;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body))>2000 OR _delete IS NULL OR (NOT _delete AND (_body !~ '[^[:space:]]' OR char_length(btrim(_body))<1)) OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_comment_id,btrim(_body),_expected_revision,_delete);cached:=private.support_cached_request(_request_id,'news_comment',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('news-comment:'||actor::text,0));
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 IF NOT _delete AND NOT private.news_visible(_post_id) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF _comment_id IS NULL THEN
  IF _delete OR _expected_revision<>0 THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
  IF (SELECT count(*) FROM private.news_comments WHERE author_id=actor AND created_at>now()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'NEWS_RATE_LIMIT';END IF;
  INSERT INTO private.news_comments(post_id,author_id,body) VALUES(_post_id,actor,btrim(_body)) RETURNING * INTO c;
 ELSE
  SELECT * INTO c FROM private.news_comments WHERE id=_comment_id AND post_id=_post_id AND author_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_FORBIDDEN';END IF;
  IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
  UPDATE private.news_comments SET body=CASE WHEN _delete THEN '' ELSE btrim(_body) END,deleted_at=CASE WHEN _delete THEN now() END,revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
 END IF;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,_post_id,c.id,CASE WHEN _delete THEN 'comment_delete' ELSE 'comment_save' END);
 RETURN private.support_finish_request(_request_id,'news_comment',payload,jsonb_build_object('commentId',c.id,'revision',c.revision));
END $$;
CREATE FUNCTION public.news_set_reaction(_post_id uuid,_target_kind text,_target_id uuid,_liked boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); n private.counselor_news;
BEGIN
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 IF _liked IS NULL OR _target_kind IS NULL OR _target_kind NOT IN ('post','comment') OR NOT private.news_visible(_post_id) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF (_target_kind='post' AND _target_id IS DISTINCT FROM _post_id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.news_comments WHERE id=_target_id AND post_id=_post_id AND NOT hidden AND deleted_at IS NULL)) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF _liked THEN INSERT INTO private.news_reactions VALUES(actor,_post_id,_target_kind,_target_id) ON CONFLICT DO NOTHING;
 ELSE DELETE FROM private.news_reactions WHERE actor_id=actor AND target_kind=_target_kind AND target_id=_target_id;END IF;
 RETURN jsonb_build_object('liked',_liked);
END $$;
CREATE FUNCTION public.news_report(_post_id uuid,_target_kind text,_target_id uuid,_reason text,_detail text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; report_id uuid; snapshot text; n private.counselor_news;
BEGIN
 IF _reason IS NULL OR _reason NOT IN ('privacy','abuse','spam','other') OR _detail IS NULL OR char_length(btrim(_detail)) NOT BETWEEN 5 AND 500 OR _detail !~ '[^[:space:]]' OR _target_kind IS NULL OR _target_kind NOT IN ('post','comment') THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_target_kind,_target_id,_reason,btrim(_detail));cached:=private.support_cached_request(_request_id,'news_report',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('news-report:'||actor::text,0));
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 IF NOT private.news_visible(_post_id) OR (_target_kind='post' AND _target_id IS DISTINCT FROM _post_id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.news_comments WHERE id=_target_id AND post_id=_post_id AND deleted_at IS NULL AND NOT hidden)) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 SELECT id INTO report_id FROM private.news_reports WHERE reporter_id=actor AND target_kind=_target_kind AND target_id=_target_id;
 IF report_id IS NULL THEN
  IF (SELECT count(*) FROM private.news_reports WHERE reporter_id=actor AND created_at>now()-interval '24 hours')>=5 THEN RAISE EXCEPTION 'NEWS_RATE_LIMIT';END IF;
  IF _target_kind='post' THEN snapshot:=n.published_title||E'\n'||n.published_body;
  ELSE SELECT body INTO snapshot FROM private.news_comments WHERE id=_target_id AND post_id=_post_id;END IF;
  INSERT INTO private.news_reports(reporter_id,post_id,target_kind,target_id,reason,detail,reported_text) VALUES(actor,_post_id,_target_kind,_target_id,_reason,btrim(_detail),snapshot) RETURNING id INTO report_id;
 END IF;
 RETURN private.support_finish_request(_request_id,'news_report',payload,jsonb_build_object('received',true,'reportId',report_id));
END $$;
CREATE FUNCTION public.news_list_reports(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE items jsonb; total integer;
BEGIN
 PERFORM private.support_require_admin();IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 SELECT count(*) INTO total FROM private.news_reports;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'postId',r.post_id,'targetKind',r.target_kind,'targetId',r.target_id,'reason',r.reason,'detail',r.detail,'status',r.status,'revision',r.revision,'resolution',r.resolution,
 'targetText',CASE WHEN r.target_kind='post' THEN COALESCE(n.published_title||E'\n'||n.published_body,'현재 게시본 없음') ELSE c.body END,
 'reportedText',r.reported_text,'targetRevision',CASE WHEN r.target_kind='post' THEN n.publication_revision ELSE c.revision END,
 'hidden',CASE WHEN r.target_kind='post' THEN n.hidden ELSE c.hidden END,
 'deleted',n.deleted_at IS NOT NULL OR (r.target_kind='comment' AND c.deleted_at IS NOT NULL)) ORDER BY r.created_at DESC,r.id),'[]') INTO items
 FROM (SELECT * FROM private.news_reports ORDER BY created_at DESC,id LIMIT 20 OFFSET (_page-1)*20) r JOIN private.counselor_news n ON n.id=r.post_id LEFT JOIN private.news_comments c ON c.id=r.target_id AND r.target_kind='comment';
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.news_moderate(_report_id uuid,_hidden boolean,_note text,_expected_revision integer,_target_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin(); payload jsonb; cached jsonb; r private.news_reports; n private.counselor_news; c private.news_comments;
BEGIN
 IF _hidden IS NULL OR _note IS NULL OR char_length(btrim(_note)) NOT BETWEEN 5 AND 500 OR _note !~ '[^[:space:]]' OR _expected_revision IS NULL OR _target_revision IS NULL OR _target_revision<0 THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 payload:=jsonb_build_array(_report_id,_hidden,btrim(_note),_expected_revision,_target_revision);cached:=private.support_cached_request(_request_id,'news_moderate',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO r FROM private.news_reports WHERE id=_report_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF r.revision<>_expected_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=r.post_id FOR UPDATE;
 IF n.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF r.target_kind='post' THEN
  IF n.publication_revision<>_target_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
  UPDATE private.counselor_news SET hidden=_hidden,publication_revision=publication_revision+1 WHERE id=r.post_id AND deleted_at IS NULL;
 ELSE
  SELECT * INTO c FROM private.news_comments WHERE id=r.target_id AND post_id=r.post_id FOR UPDATE;
  IF c.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
  IF c.revision<>_target_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
  UPDATE private.news_comments SET hidden=_hidden,revision=revision+1 WHERE id=r.target_id AND deleted_at IS NULL;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 UPDATE private.news_reports SET status='resolved',revision=revision+1,resolution=btrim(_note) WHERE id=r.id;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action,reason) VALUES(actor,r.post_id,r.target_id,CASE WHEN _hidden THEN 'moderation_hide' ELSE 'moderation_restore' END,btrim(_note));
 RETURN private.support_finish_request(_request_id,'news_moderate',payload,jsonb_build_object('hidden',_hidden));
END $$;
REVOKE ALL ON FUNCTION private.news_visible(uuid),private.news_manage(uuid),private.news_json(private.counselor_news,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.news_list_posts(text,integer,boolean,uuid),public.news_get_post(uuid,integer,boolean),
 public.news_save_post(uuid,uuid,text,text,integer,uuid),public.news_set_publication(uuid,text,integer,integer,uuid),
 public.news_save_comment(uuid,uuid,text,integer,boolean,uuid),public.news_set_reaction(uuid,text,uuid,boolean),
 public.news_report(uuid,text,uuid,text,text,uuid),public.news_list_reports(integer),public.news_moderate(uuid,boolean,text,integer,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.news_list_posts(text,integer,boolean,uuid),public.news_get_post(uuid,integer,boolean) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.news_save_post(uuid,uuid,text,text,integer,uuid),public.news_set_publication(uuid,text,integer,integer,uuid),
 public.news_save_comment(uuid,uuid,text,integer,boolean,uuid),public.news_set_reaction(uuid,text,uuid,boolean),
 public.news_report(uuid,text,uuid,text,text,uuid),public.news_list_reports(integer),public.news_moderate(uuid,boolean,text,integer,integer,uuid) TO authenticated;
COMMIT;
