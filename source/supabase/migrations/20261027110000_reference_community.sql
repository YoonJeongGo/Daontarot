-- Daon community. Separate from verified booking reviews, counselor news and service notices.
-- Depends on support request helpers (20261027030000) and private.has_role.
-- No seeds, outbound messages, hosted DB connections or privileged client key.
BEGIN;
CREATE TABLE private.forum_posts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), author_id uuid NOT NULL REFERENCES auth.users(id),
 alias_id uuid NOT NULL DEFAULT gen_random_uuid(),
 board text NOT NULL CHECK(board IN ('general','anonymous','review','magazine','notice')),
 topic text NOT NULL CHECK(topic IN ('general','love','career','money','fortune')),
 specialty text NOT NULL CHECK(specialty IN ('all','saju','shinjeom','tarot')),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160),
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 10000),
 published_title text, published_body text, published_topic text, published_specialty text,
 published_at timestamptz, revision integer NOT NULL DEFAULT 1,
 hidden boolean NOT NULL DEFAULT false, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.forum_comments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), post_id uuid NOT NULL REFERENCES private.forum_posts(id),
 author_id uuid NOT NULL REFERENCES auth.users(id), alias_id uuid NOT NULL DEFAULT gen_random_uuid(),
 parent_id uuid REFERENCES private.forum_comments(id), body text NOT NULL CHECK(char_length(body)<=2000),
 revision integer NOT NULL DEFAULT 1, hidden boolean NOT NULL DEFAULT false, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.forum_reactions (
 actor_id uuid NOT NULL REFERENCES auth.users(id), post_id uuid NOT NULL REFERENCES private.forum_posts(id),
 target_kind text NOT NULL CHECK(target_kind IN ('post','comment')), target_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,target_kind,target_id)
);
CREATE TABLE private.forum_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES auth.users(id),
 post_id uuid NOT NULL REFERENCES private.forum_posts(id), target_kind text NOT NULL CHECK(target_kind IN ('post','comment')),
 target_id uuid NOT NULL, reason text NOT NULL CHECK(reason IN ('privacy','abuse','spam','other')),
 detail text NOT NULL CHECK(char_length(detail) BETWEEN 5 AND 500), reported_text text NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')), revision integer NOT NULL DEFAULT 1,
 resolution text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(reporter_id,target_kind,target_id)
);
CREATE TABLE private.forum_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL REFERENCES auth.users(id),
 post_id uuid REFERENCES private.forum_posts(id), target_id uuid, action text NOT NULL,
 reason text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.forum_posts(board,created_at DESC,id);
CREATE INDEX ON private.forum_posts(author_id,created_at DESC,id);
CREATE INDEX ON private.forum_comments(post_id,created_at,id);
CREATE INDEX ON private.forum_comments(author_id,created_at DESC);
CREATE INDEX ON private.forum_reports(status,created_at DESC,id);
ALTER TABLE private.forum_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.forum_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.forum_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.forum_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.forum_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.forum_posts,private.forum_comments,private.forum_reactions,private.forum_reports,private.forum_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.forum_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.forum_visible(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.forum_posts WHERE id=_id AND published_at IS NOT NULL AND NOT hidden AND deleted_at IS NULL)
$$;
CREATE FUNCTION private.forum_comment_visible(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.forum_comments c WHERE c.id=_id AND c.deleted_at IS NULL AND NOT c.hidden AND private.forum_visible(c.post_id)
  AND (c.parent_id IS NULL OR EXISTS(SELECT 1 FROM private.forum_comments p WHERE p.id=c.parent_id AND p.post_id=c.post_id AND p.parent_id IS NULL AND p.deleted_at IS NULL AND NOT p.hidden)))
$$;
CREATE FUNCTION private.forum_post_json(_p private.forum_posts,_manage boolean) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_p.id,'board',_p.board,
 'topic',CASE WHEN _manage THEN _p.topic ELSE _p.published_topic END,'specialty',CASE WHEN _manage THEN _p.specialty ELSE _p.published_specialty END,
 'title',CASE WHEN _manage THEN _p.title ELSE _p.published_title END,'body',CASE WHEN _manage THEN _p.body ELSE _p.published_body END,
 'alias',CASE WHEN _p.board='anonymous' THEN '익명' WHEN _p.board IN ('magazine','notice') THEN '다온 운영팀' ELSE '회원 '||left(replace(_p.alias_id::text,'-',''),6) END,
 'createdAt',_p.created_at,'publishedAt',_p.published_at,'revision',_p.revision,'canEdit',COALESCE(_p.author_id=auth.uid(),false),
 'commentCount',(SELECT count(*) FROM private.forum_comments WHERE post_id=_p.id AND private.forum_comment_visible(id)),
 'reactionCount',(SELECT count(*) FROM private.forum_reactions WHERE target_kind='post' AND target_id=_p.id),
 'liked',EXISTS(SELECT 1 FROM private.forum_reactions WHERE actor_id=auth.uid() AND target_kind='post' AND target_id=_p.id)) ||
 CASE WHEN _manage THEN jsonb_build_object('hidden',_p.hidden,'published',_p.published_at IS NOT NULL) ELSE '{}'::jsonb END
$$;
CREATE FUNCTION public.forum_list_posts(_board text DEFAULT 'all',_topic text DEFAULT 'all',_specialty text DEFAULT 'all',_sort text DEFAULT 'latest',_query text DEFAULT '',_page integer DEFAULT 1,_scope text DEFAULT 'all') RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb; total integer;
BEGIN
 IF _board IS NULL OR _board NOT IN ('all','general','anonymous','review','magazine','notice') OR _topic IS NULL OR _topic NOT IN ('all','general','love','career','money','fortune') OR _specialty IS NULL OR _specialty NOT IN ('all','saju','shinjeom','tarot') OR _sort IS NULL OR _sort NOT IN ('latest','popular','week','month') OR _query IS NULL OR char_length(_query)>80 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _scope IS NULL OR _scope NOT IN ('all','mine','commented') THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 IF _scope<>'all' THEN PERFORM private.support_require_user();END IF;
 WITH eligible AS (
  SELECT p.*,CASE WHEN _scope='mine' THEN p.title ELSE p.published_title END read_title,
  CASE WHEN _scope='mine' THEN p.body ELSE p.published_body END read_body,
  CASE WHEN _scope='mine' THEN p.topic ELSE p.published_topic END read_topic,
  CASE WHEN _scope='mine' THEN p.specialty ELSE p.published_specialty END read_specialty
  FROM private.forum_posts p WHERE (_board='all' OR p.board=_board) AND
  CASE WHEN _scope='mine' THEN p.author_id=auth.uid() AND p.deleted_at IS NULL ELSE private.forum_visible(p.id) END AND
  (_scope<>'commented' OR EXISTS(SELECT 1 FROM private.forum_comments c WHERE c.post_id=p.id AND c.author_id=auth.uid() AND private.forum_comment_visible(c.id)))
 ), filtered AS (
  SELECT * FROM eligible WHERE (_topic='all' OR read_topic=_topic) AND (_specialty='all' OR read_specialty=_specialty)
  AND (strpos(lower(read_title||E'\n'||read_body),lower(btrim(_query)))>0 OR btrim(_query)='')
 ), ranked AS (
  SELECT f.*,(SELECT count(*) FROM private.forum_reactions r WHERE r.target_kind='post' AND r.target_id=f.id AND
   (_sort NOT IN ('week','month') OR r.created_at>now()-CASE WHEN _sort='week' THEN interval '7 days' ELSE interval '30 days' END)) score FROM filtered f
 ), paged AS (
  SELECT * FROM ranked ORDER BY CASE WHEN _sort<>'latest' THEN score END DESC,created_at DESC,id LIMIT 10 OFFSET (_page-1)*10
 ) SELECT (SELECT count(*) FROM filtered),COALESCE(jsonb_agg(private.forum_post_json((SELECT p FROM private.forum_posts p WHERE p.id=x.id),_scope='mine') ORDER BY CASE WHEN _sort<>'latest' THEN score END DESC,created_at DESC,id),'[]') INTO total,items FROM paged x;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',10);
END $$;
CREATE FUNCTION public.forum_get_post(_post_id uuid,_page integer DEFAULT 1,_manage boolean DEFAULT false) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p private.forum_posts; comments jsonb; total integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _manage IS NULL THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 SELECT * INTO p FROM private.forum_posts WHERE id=_post_id;
 IF NOT FOUND OR p.deleted_at IS NOT NULL OR (CASE WHEN _manage THEN auth.uid() IS NULL OR p.author_id<>auth.uid() ELSE NOT private.forum_visible(p.id) END) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 SELECT count(*) INTO total FROM private.forum_comments WHERE post_id=p.id AND private.forum_comment_visible(id);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'body',c.body,
  'alias',CASE WHEN c.author_id=p.author_id THEN '글쓴이' WHEN p.board='anonymous' THEN '익명 '||left(replace(c.alias_id::text,'-',''),4) ELSE '회원 '||left(replace(c.alias_id::text,'-',''),6) END,
  'createdAt',c.created_at,'revision',c.revision,'canEdit',COALESCE(c.author_id=auth.uid(),false),
  'reactionCount',(SELECT count(*) FROM private.forum_reactions WHERE target_kind='comment' AND target_id=c.id),
  'liked',EXISTS(SELECT 1 FROM private.forum_reactions WHERE actor_id=auth.uid() AND target_kind='comment' AND target_id=c.id)) ORDER BY c.created_at,c.id),'[]') INTO comments
 FROM (SELECT * FROM private.forum_comments WHERE post_id=p.id AND private.forum_comment_visible(id) ORDER BY created_at,id LIMIT 20 OFFSET (_page-1)*20) c;
 RETURN jsonb_build_object('post',private.forum_post_json(p,_manage),'comments',comments,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.forum_save_post(_post_id uuid,_board text,_topic text,_specialty text,_title text,_body text,_expected_revision integer,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; p private.forum_posts;
BEGIN
 IF _board IS NULL OR _board NOT IN ('general','anonymous','review','magazine','notice') OR _topic IS NULL OR _topic NOT IN ('general','love','career','money','fortune') OR _specialty IS NULL OR _specialty NOT IN ('all','saju','shinjeom','tarot') OR _title IS NULL OR _body IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 160 OR char_length(btrim(_body)) NOT BETWEEN 1 AND 10000 OR _title !~ '[^[:space:]]' OR _body !~ '[^[:space:]]' OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 IF _board IN ('magazine','notice') AND NOT private.has_role(actor,'admin') THEN RAISE EXCEPTION 'FORUM_FORBIDDEN';END IF;
 payload:=jsonb_build_array(_post_id,_board,_topic,_specialty,btrim(_title),btrim(_body),_expected_revision);
 cached:=private.support_cached_request(_request_id,'forum_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('forum-post:'||actor::text,0));
 IF _post_id IS NULL THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
  IF (SELECT count(*) FROM private.forum_posts WHERE author_id=actor AND created_at>now()-interval '24 hours')>=20 THEN RAISE EXCEPTION 'FORUM_RATE_LIMIT';END IF;
  INSERT INTO private.forum_posts(author_id,board,topic,specialty,title,body) VALUES(actor,_board,_topic,_specialty,btrim(_title),btrim(_body)) RETURNING * INTO p;
 ELSE
  SELECT * INTO p FROM private.forum_posts WHERE id=_post_id AND author_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FORUM_FORBIDDEN';END IF;
  IF p.board<>_board OR p.revision<>_expected_revision THEN RAISE EXCEPTION 'FORUM_CONFLICT';END IF;
  UPDATE private.forum_posts SET topic=_topic,specialty=_specialty,title=btrim(_title),body=btrim(_body),revision=revision+1,updated_at=now() WHERE id=p.id RETURNING * INTO p;
 END IF;
 INSERT INTO private.forum_audit(actor_id,post_id,target_id,action) VALUES(actor,p.id,p.id,'save');
 RETURN private.support_finish_request(_request_id,'forum_save',payload,private.forum_post_json(p,true));
END $$;
CREATE FUNCTION public.forum_set_publication(_post_id uuid,_action text,_expected_revision integer,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; p private.forum_posts;
BEGIN
 IF _action IS NULL OR _action NOT IN ('publish','unpublish','delete') OR _expected_revision IS NULL THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_action,_expected_revision);cached:=private.support_cached_request(_request_id,'forum_publication',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO p FROM private.forum_posts WHERE id=_post_id AND author_id=actor AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND OR (p.board IN ('magazine','notice') AND NOT private.has_role(actor,'admin')) THEN RAISE EXCEPTION 'FORUM_FORBIDDEN';END IF;
 IF p.revision<>_expected_revision THEN RAISE EXCEPTION 'FORUM_CONFLICT';END IF;
 IF _action='publish' AND p.hidden THEN RAISE EXCEPTION 'FORUM_PUBLICATION_BLOCKED';END IF;
 UPDATE private.forum_posts SET published_title=CASE WHEN _action='publish' THEN title END,published_body=CASE WHEN _action='publish' THEN body END,
 published_topic=CASE WHEN _action='publish' THEN topic END,published_specialty=CASE WHEN _action='publish' THEN specialty END,
 published_at=CASE WHEN _action='publish' THEN COALESCE(published_at,now()) END,
 deleted_at=CASE WHEN _action='delete' THEN now() END,revision=revision+1,updated_at=now() WHERE id=p.id RETURNING * INTO p;
 INSERT INTO private.forum_audit(actor_id,post_id,target_id,action) VALUES(actor,p.id,p.id,_action);
 RETURN private.support_finish_request(_request_id,'forum_publication',payload,jsonb_build_object('postId',p.id,'action',_action,'revision',p.revision));
END $$;
CREATE FUNCTION public.forum_save_comment(_post_id uuid,_comment_id uuid,_parent_id uuid,_body text,_expected_revision integer,_delete boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; c private.forum_comments; p private.forum_posts;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body))>2000 OR _delete IS NULL OR (NOT _delete AND (_body !~ '[^[:space:]]' OR char_length(btrim(_body))<1)) OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_comment_id,_parent_id,btrim(_body),_expected_revision,_delete);cached:=private.support_cached_request(_request_id,'forum_comment',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('forum-comment:'||actor::text,0));
 SELECT * INTO p FROM private.forum_posts WHERE id=_post_id FOR UPDATE;
 IF NOT FOUND OR (NOT _delete AND NOT private.forum_visible(p.id)) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 IF _comment_id IS NULL THEN
  IF _delete OR _expected_revision<>0 THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
  IF _parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.forum_comments WHERE id=_parent_id AND post_id=p.id AND parent_id IS NULL AND private.forum_comment_visible(id)) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
  IF (SELECT count(*) FROM private.forum_comments WHERE author_id=actor AND created_at>now()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'FORUM_RATE_LIMIT';END IF;
  INSERT INTO private.forum_comments(post_id,author_id,parent_id,body) VALUES(p.id,actor,_parent_id,btrim(_body)) RETURNING * INTO c;
 ELSE
  SELECT * INTO c FROM private.forum_comments WHERE id=_comment_id AND post_id=p.id AND author_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FORUM_FORBIDDEN';END IF;
  IF c.revision<>_expected_revision OR c.parent_id IS DISTINCT FROM _parent_id THEN RAISE EXCEPTION 'FORUM_CONFLICT';END IF;
  IF NOT _delete AND NOT private.forum_comment_visible(c.id) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
  UPDATE private.forum_comments SET body=CASE WHEN _delete THEN '' ELSE btrim(_body) END,deleted_at=CASE WHEN _delete THEN now() END,revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
 END IF;
 INSERT INTO private.forum_audit(actor_id,post_id,target_id,action) VALUES(actor,p.id,c.id,CASE WHEN _delete THEN 'comment_delete' ELSE 'comment_save' END);
 RETURN private.support_finish_request(_request_id,'forum_comment',payload,jsonb_build_object('commentId',c.id,'revision',c.revision));
END $$;
CREATE FUNCTION public.forum_set_reaction(_post_id uuid,_target_kind text,_target_id uuid,_liked boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb;
BEGIN
 IF _liked IS NULL OR _target_kind IS NULL OR _target_kind NOT IN ('post','comment') THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_target_kind,_target_id,_liked);cached:=private.support_cached_request(_request_id,'forum_react',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('forum-reaction:'||actor::text,0));
 IF (SELECT count(*) FROM private.forum_audit WHERE actor_id=actor AND action='reaction' AND created_at>now()-interval '1 hour')>=120 THEN RAISE EXCEPTION 'FORUM_RATE_LIMIT';END IF;
 PERFORM 1 FROM private.forum_posts WHERE id=_post_id FOR UPDATE;
 IF NOT private.forum_visible(_post_id) OR (_target_kind='post' AND _target_id IS DISTINCT FROM _post_id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.forum_comments WHERE id=_target_id AND post_id=_post_id AND private.forum_comment_visible(id))) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 IF _liked THEN INSERT INTO private.forum_reactions(actor_id,post_id,target_kind,target_id) VALUES(actor,_post_id,_target_kind,_target_id) ON CONFLICT DO NOTHING;
 ELSE DELETE FROM private.forum_reactions WHERE actor_id=actor AND target_kind=_target_kind AND target_id=_target_id;END IF;
 INSERT INTO private.forum_audit(actor_id,post_id,target_id,action) VALUES(actor,_post_id,_target_id,'reaction');
 RETURN private.support_finish_request(_request_id,'forum_react',payload,jsonb_build_object('liked',_liked));
END $$;
CREATE FUNCTION public.forum_report(_post_id uuid,_target_kind text,_target_id uuid,_reason text,_detail text,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; p private.forum_posts; report_id uuid; snapshot text;
BEGIN
 IF _reason IS NULL OR _reason NOT IN ('privacy','abuse','spam','other') OR _detail IS NULL OR char_length(btrim(_detail)) NOT BETWEEN 5 AND 500 OR _detail !~ '[^[:space:]]' OR _target_kind IS NULL OR _target_kind NOT IN ('post','comment') THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_target_kind,_target_id,_reason,btrim(_detail));cached:=private.support_cached_request(_request_id,'forum_report',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('forum-report:'||actor::text,0));
 SELECT * INTO p FROM private.forum_posts WHERE id=_post_id FOR UPDATE;
 IF NOT private.forum_visible(_post_id) OR (_target_kind='post' AND _target_id IS DISTINCT FROM _post_id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.forum_comments WHERE id=_target_id AND post_id=_post_id AND private.forum_comment_visible(id))) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 SELECT id INTO report_id FROM private.forum_reports WHERE reporter_id=actor AND target_kind=_target_kind AND target_id=_target_id;
 IF report_id IS NULL THEN
  IF (SELECT count(*) FROM private.forum_reports WHERE reporter_id=actor AND created_at>now()-interval '24 hours')>=5 THEN RAISE EXCEPTION 'FORUM_RATE_LIMIT';END IF;
  IF _target_kind='post' THEN snapshot:=p.published_title||E'\n'||p.published_body;ELSE SELECT body INTO snapshot FROM private.forum_comments WHERE id=_target_id;END IF;
  INSERT INTO private.forum_reports(reporter_id,post_id,target_kind,target_id,reason,detail,reported_text) VALUES(actor,_post_id,_target_kind,_target_id,_reason,btrim(_detail),snapshot) RETURNING id INTO report_id;
 END IF;
 RETURN private.support_finish_request(_request_id,'forum_report',payload,jsonb_build_object('received',true,'reportId',report_id));
END $$;
CREATE FUNCTION public.forum_list_reports(_page integer DEFAULT 1,_status text DEFAULT 'all') RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin(); items jsonb; total integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _status IS NULL OR _status NOT IN ('all','open','resolved') THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 SELECT count(*) INTO total FROM private.forum_reports WHERE _status='all' OR status=_status;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'postId',r.post_id,'targetKind',r.target_kind,'targetId',r.target_id,
 'reason',r.reason,'detail',r.detail,'reportedText',r.reported_text,'status',r.status,'revision',r.revision,'resolution',r.resolution,
 'targetText',CASE WHEN r.target_kind='post' THEN COALESCE(p.published_title||E'\n'||p.published_body,'게시된 내용 없음') ELSE c.body END,
 'targetRevision',CASE WHEN r.target_kind='post' THEN p.revision ELSE c.revision END,
 'hidden',CASE WHEN r.target_kind='post' THEN p.hidden ELSE c.hidden END,
 'deleted',p.deleted_at IS NOT NULL OR (r.target_kind='comment' AND c.deleted_at IS NOT NULL),
 'history',(SELECT COALESCE(jsonb_agg(jsonb_build_object('action',a.action,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.created_at,a.id),'[]') FROM private.forum_audit a WHERE a.target_id=r.target_id AND a.action IN ('moderation_hide','moderation_restore'))) ORDER BY r.created_at DESC,r.id),'[]') INTO items
 FROM (SELECT * FROM private.forum_reports WHERE _status='all' OR status=_status ORDER BY created_at DESC,id LIMIT 20 OFFSET (_page-1)*20) r JOIN private.forum_posts p ON p.id=r.post_id LEFT JOIN private.forum_comments c ON c.id=r.target_id AND r.target_kind='comment';
 INSERT INTO private.forum_audit(actor_id,action,reason) VALUES(actor,'reports_read','신고 검토 목록 열람');
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.forum_moderate(_report_id uuid,_hidden boolean,_note text,_expected_revision integer,_target_revision integer,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_admin(); payload jsonb; cached jsonb; r private.forum_reports; p private.forum_posts; c private.forum_comments;
BEGIN
 IF _hidden IS NULL OR _note IS NULL OR char_length(btrim(_note)) NOT BETWEEN 5 AND 500 OR _note !~ '[^[:space:]]' OR _expected_revision IS NULL OR _target_revision IS NULL THEN RAISE EXCEPTION 'FORUM_INVALID';END IF;
 payload:=jsonb_build_array(_report_id,_hidden,btrim(_note),_expected_revision,_target_revision);cached:=private.support_cached_request(_request_id,'forum_moderate',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 -- Match the post -> comment lock order used by all writers before locking the report.
 SELECT * INTO r FROM private.forum_reports WHERE id=_report_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 SELECT * INTO p FROM private.forum_posts WHERE id=r.post_id FOR UPDATE;
 SELECT * INTO r FROM private.forum_reports WHERE id=_report_id FOR UPDATE;
 IF p.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 IF r.revision<>_expected_revision THEN RAISE EXCEPTION 'FORUM_CONFLICT';END IF;
 IF r.target_kind='post' THEN
  IF p.revision<>_target_revision THEN RAISE EXCEPTION 'FORUM_CONFLICT';END IF;
  UPDATE private.forum_posts SET hidden=_hidden,revision=revision+1 WHERE id=p.id;
 ELSE
  SELECT * INTO c FROM private.forum_comments WHERE id=r.target_id AND post_id=r.post_id FOR UPDATE;
  IF NOT FOUND OR c.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
  IF c.revision<>_target_revision THEN RAISE EXCEPTION 'FORUM_CONFLICT';END IF;
  UPDATE private.forum_comments SET hidden=_hidden,revision=revision+1 WHERE id=c.id;
 END IF;
 UPDATE private.forum_reports SET status='resolved',resolution=btrim(_note),revision=revision+1 WHERE id=r.id;
 INSERT INTO private.forum_audit(actor_id,post_id,target_id,action,reason) VALUES(actor,r.post_id,r.target_id,CASE WHEN _hidden THEN 'moderation_hide' ELSE 'moderation_restore' END,btrim(_note));
 RETURN private.support_finish_request(_request_id,'forum_moderate',payload,jsonb_build_object('hidden',_hidden));
END $$;
REVOKE ALL ON FUNCTION private.forum_visible(uuid),private.forum_comment_visible(uuid),private.forum_post_json(private.forum_posts,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.forum_list_posts(text,text,text,text,text,integer,text),public.forum_get_post(uuid,integer,boolean),public.forum_save_post(uuid,text,text,text,text,text,integer,uuid),public.forum_set_publication(uuid,text,integer,uuid),public.forum_save_comment(uuid,uuid,uuid,text,integer,boolean,uuid),public.forum_set_reaction(uuid,text,uuid,boolean,uuid),public.forum_report(uuid,text,uuid,text,text,uuid),public.forum_list_reports(integer,text),public.forum_moderate(uuid,boolean,text,integer,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.forum_list_posts(text,text,text,text,text,integer,text),public.forum_get_post(uuid,integer,boolean) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.forum_save_post(uuid,text,text,text,text,text,integer,uuid),public.forum_set_publication(uuid,text,integer,uuid),public.forum_save_comment(uuid,uuid,uuid,text,integer,boolean,uuid),public.forum_set_reaction(uuid,text,uuid,boolean,uuid),public.forum_report(uuid,text,uuid,text,text,uuid),public.forum_list_reports(integer,text),public.forum_moderate(uuid,boolean,text,integer,integer,uuid) TO authenticated;
COMMIT;
