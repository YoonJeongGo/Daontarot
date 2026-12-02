-- 121. General-comment reactions are distinct from question likes and official answers.
-- Desired-state requests are idempotent; visibility is rechecked even on replay.
BEGIN;
CREATE TABLE private.qna_comment_reactions (
 comment_id uuid NOT NULL REFERENCES private.qna_comments(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(comment_id,actor_id)
);
ALTER TABLE private.qna_comment_reactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.qna_comment_reactions FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.qna_comments(_question_id uuid,_page integer DEFAULT 1) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.qna_questions; total integer; items jsonb;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id;
 IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) OR q.hidden OR q.status='draft' THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 SELECT count(*) INTO total FROM private.qna_comments WHERE question_id=q.id AND private.qna_comment_visible(id);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'body',c.body,
 'alias','회원 '||left(replace(c.id::text,'-',''),6),'parentAlias',CASE WHEN c.parent_id IS NOT NULL THEN '회원 '||left(replace(c.parent_id::text,'-',''),6) END,
 'revision',c.revision,'createdAt',c.created_at,'isOwner',c.author_id=auth.uid(),
 'reactionCount',(SELECT count(*) FROM private.qna_comment_reactions r WHERE r.comment_id=c.id),
 'liked',EXISTS(SELECT 1 FROM private.qna_comment_reactions r WHERE r.comment_id=c.id AND r.actor_id=auth.uid())) ORDER BY c.created_at,c.id),'[]'::jsonb) INTO items
 FROM (SELECT * FROM private.qna_comments WHERE question_id=q.id AND private.qna_comment_visible(id) ORDER BY created_at,id LIMIT 20 OFFSET (_page-1)*20) c;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20,'canWrite',auth.uid() IS NOT NULL AND q.status='open','closed',q.status='closed');
END $$;

CREATE FUNCTION public.qna_react_comment(_question_id uuid,_comment_id uuid,_liked boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();q private.qna_questions;payload jsonb;cached jsonb;total bigint;
BEGIN
 IF _question_id IS NULL OR _comment_id IS NULL OR _liked IS NULL OR _request_id IS NULL THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
 IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) OR q.hidden OR q.status='draft'
 OR NOT EXISTS(SELECT 1 FROM private.qna_comments c WHERE c.id=_comment_id AND c.question_id=q.id AND private.qna_comment_visible(c.id)) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF q.status<>'open' THEN RAISE EXCEPTION 'QNA_CLOSED';END IF;
 payload:=jsonb_build_array(_question_id,_comment_id,_liked);
 cached:=private.support_cached_request(_request_id,'qna_comment_react',payload);
 IF cached IS NOT NULL THEN RETURN cached;END IF;
 IF _liked THEN
  INSERT INTO private.qna_comment_reactions(comment_id,actor_id) VALUES(_comment_id,actor) ON CONFLICT DO NOTHING;
 ELSE
  DELETE FROM private.qna_comment_reactions WHERE comment_id=_comment_id AND actor_id=actor;
 END IF;
 SELECT count(*) INTO total FROM private.qna_comment_reactions WHERE comment_id=_comment_id;
 RETURN private.support_finish_request(_request_id,'qna_comment_react',payload,jsonb_build_object('liked',_liked,'reactionCount',total));
END $$;

CREATE OR REPLACE FUNCTION private.qna_question_json(_q private.qna_questions) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_q.id,'title',_q.title,'body',_q.body,'kind',_q.kind,'options',_q.options,
 'visibility',_q.visibility,'recipientId',CASE WHEN _q.author_id=auth.uid() THEN _q.recipient_id ELSE NULL END,
 'anonymous',_q.anonymous,'authorLabel',CASE WHEN _q.anonymous THEN '익명' ELSE _q.author_label END,
 'status',_q.status,'hidden',_q.hidden,'revision',_q.revision,'createdAt',_q.created_at,'isOwner',COALESCE(_q.author_id=auth.uid(),false),
 'answerCount',(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND NOT a.hidden AND t.is_active),
 'choices',COALESCE((SELECT jsonb_agg(jsonb_build_object('index',o.ordinality-1,'label',o.value,'count',(SELECT count(*) FROM private.qna_answers a JOIN public.tarotists t ON t.id=a.counselor_id WHERE a.question_id=_q.id AND a.choice=o.ordinality-1 AND NOT a.hidden AND t.is_active)) ORDER BY o.ordinality) FROM jsonb_array_elements_text(_q.options) WITH ORDINALITY o),'[]'::jsonb),
 'commentCount',CASE WHEN COALESCE(private.qna_visible(_q),false) AND NOT _q.hidden AND _q.status<>'draft' THEN (SELECT count(*) FROM private.qna_comments c WHERE c.question_id=_q.id AND private.qna_comment_visible(c.id)) ELSE 0 END,
 'reactionCount',(SELECT count(*) FROM private.qna_reactions r WHERE r.question_id=_q.id),
 'liked',EXISTS(SELECT 1 FROM private.qna_reactions r WHERE r.question_id=_q.id AND r.actor_id=auth.uid()),
 'canEdit',COALESCE(_q.author_id=auth.uid() AND NOT _q.hidden AND _q.status<>'closed' AND NOT EXISTS(SELECT 1 FROM private.qna_answers WHERE question_id=_q.id),false))
$$;
REVOKE ALL ON FUNCTION public.qna_react_comment(uuid,uuid,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.qna_react_comment(uuid,uuid,boolean,uuid) TO authenticated;
-- CREATE OR REPLACE preserves the prior qna_comments/private helper ACLs.
COMMIT;
