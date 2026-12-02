-- Logged-in community reads and public Q&A aggregates. No IP/device fingerprint,
-- private-question contribution to rankings, payments, or external provider calls.
BEGIN;
ALTER TABLE private.forum_posts ADD COLUMN view_count bigint NOT NULL DEFAULT 0 CHECK(view_count>=0);
CREATE TABLE private.forum_daily_views (
 post_id uuid NOT NULL REFERENCES private.forum_posts(id), viewer_id uuid NOT NULL REFERENCES auth.users(id),
 viewed_on date NOT NULL, PRIMARY KEY(post_id,viewer_id,viewed_on)
);
ALTER TABLE private.forum_daily_views ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.forum_daily_views FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.forum_record_view(_post_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;p private.forum_posts;added integer;today date:=(now() AT TIME ZONE 'UTC')::date;
BEGIN
 actor:=private.support_require_user();
 SELECT * INTO p FROM private.forum_posts WHERE id=_post_id FOR UPDATE;
 IF NOT FOUND OR NOT private.forum_visible(p.id) THEN RAISE EXCEPTION 'FORUM_NOT_FOUND';END IF;
 IF p.author_id<>actor THEN
  -- Only the viewer's current day dedupe keys are needed. The aggregate remains.
  DELETE FROM private.forum_daily_views WHERE viewer_id=actor AND viewed_on<today;
  INSERT INTO private.forum_daily_views VALUES(p.id,actor,today) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS added=ROW_COUNT;
  IF added=1 THEN UPDATE private.forum_posts SET view_count=view_count+1 WHERE id=p.id RETURNING * INTO p;END IF;
 END IF;
 RETURN jsonb_build_object('viewCount',p.view_count);
END $$;
CREATE OR REPLACE FUNCTION private.forum_post_json(_p private.forum_posts,_manage boolean) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_p.id,'board',_p.board,
 'topic',CASE WHEN _manage THEN _p.topic ELSE _p.published_topic END,'specialty',CASE WHEN _manage THEN _p.specialty ELSE _p.published_specialty END,
 'title',CASE WHEN _manage THEN _p.title ELSE _p.published_title END,'body',CASE WHEN _manage THEN _p.body ELSE _p.published_body END,
 'alias',CASE WHEN _p.board='anonymous' THEN '익명' WHEN _p.board IN ('magazine','notice') THEN '다온 운영팀' ELSE '회원 '||left(replace(_p.alias_id::text,'-',''),6) END,
 'createdAt',_p.created_at,'publishedAt',_p.published_at,'revision',_p.revision,'canEdit',COALESCE(_p.author_id=auth.uid(),false),
 'commentCount',(SELECT count(*) FROM private.forum_comments WHERE post_id=_p.id AND private.forum_comment_visible(id)),
 'reactionCount',(SELECT count(*) FROM private.forum_reactions WHERE target_kind='post' AND target_id=_p.id),'viewCount',_p.view_count,
 'liked',EXISTS(SELECT 1 FROM private.forum_reactions WHERE actor_id=auth.uid() AND target_kind='post' AND target_id=_p.id)) ||
 CASE WHEN _manage THEN jsonb_build_object('hidden',_p.hidden,'published',_p.published_at IS NOT NULL) ELSE '{}'::jsonb END
$$;
CREATE OR REPLACE FUNCTION private.qna_question_json(_q private.qna_questions) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_q.id,'title',_q.title,'body',_q.body,'kind',_q.kind,'options',_q.options,
 'visibility',_q.visibility,'recipientId',CASE WHEN _q.author_id=auth.uid() THEN _q.recipient_id ELSE NULL END,
 'anonymous',_q.anonymous,'authorLabel',CASE WHEN _q.anonymous THEN '익명' ELSE _q.author_label END,
 'status',_q.status,'hidden',_q.hidden,'revision',_q.revision,'createdAt',_q.created_at,'isOwner',COALESCE(_q.author_id=auth.uid(),false),
 'answerCount',(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND NOT a.hidden AND t.is_active),
 'choices',COALESCE((SELECT jsonb_agg(jsonb_build_object('index',o.ordinality-1,'label',o.value,'count',(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND a.choice=o.ordinality-1 AND NOT a.hidden AND t.is_active)) ORDER BY o.ordinality) FROM jsonb_array_elements_text(_q.options) WITH ORDINALITY o),'[]'::jsonb),
 'reactionCount',(SELECT count(*) FROM private.qna_reactions r WHERE r.question_id=_q.id),
 'liked',EXISTS(SELECT 1 FROM private.qna_reactions r WHERE r.question_id=_q.id AND r.actor_id=auth.uid()),
 'canEdit',COALESCE(_q.author_id=auth.uid() AND NOT _q.hidden AND _q.status<>'closed' AND NOT EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=_q.id),false))
$$;
-- Daon design: recent 30 days, at least 3 distinct public question authors.
-- Sort by visible answer count desc, distinct authors desc, last answer desc, ID asc.
-- This is participation, never a quality/expertise score. Computed on request.
CREATE FUNCTION public.qna_participation_leaders() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 WITH eligible AS (
  SELECT a.counselor_id,a.question_id,a.created_at,q.author_id FROM private.qna_answers a
  JOIN private.qna_questions q ON q.id=a.question_id JOIN public.tarotists t ON t.id=a.counselor_id
  WHERE NOT a.hidden AND t.is_active AND q.visibility='public' AND q.status<>'draft' AND NOT q.hidden AND q.deleted_at IS NULL
  AND a.created_at>=now()-interval '30 days'
 ), ranked AS (
  SELECT counselor_id,count(*) answer_count,count(DISTINCT author_id) author_count,max(created_at) last_answer
  FROM eligible GROUP BY counselor_id HAVING count(DISTINCT author_id)>=3
 ), leaders AS (
  SELECT r.*,t.name,t.specialty,row_number() OVER(ORDER BY r.answer_count DESC,r.author_count DESC,r.last_answer DESC,r.counselor_id) place
  FROM ranked r JOIN public.tarotists t ON t.id=r.counselor_id
 ) SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(jsonb_build_object('counselorId',counselor_id,'name',name,'specialty',specialty,'answerCount',answer_count,'authorCount',author_count,'place',place) ORDER BY place) FROM leaders WHERE place<=10),'[]'::jsonb),'days',30,'minimumAuthors',3)
$$;
REVOKE ALL ON FUNCTION public.forum_record_view(uuid),public.qna_participation_leaders() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.forum_record_view(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.qna_participation_leaders() TO anon,authenticated;
COMMIT;
