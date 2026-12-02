-- 120. General discussion is separate from verified counselor answers/choice totals.
-- Open questions allow create/edit; closed questions retain reads and author deletion.
BEGIN;
ALTER TABLE public.notifications DROP CONSTRAINT notifications_internal_destination;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_internal_destination CHECK(destination IS NULL OR
 (event_key IS NOT NULL AND (destination IN ('/counselor-apply','/counselor-profile') OR
 destination ~ '^/(news|questions|community/post)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')));
CREATE TABLE private.qna_comments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),question_id uuid NOT NULL REFERENCES private.qna_questions(id),
 parent_id uuid REFERENCES private.qna_comments(id),author_id uuid NOT NULL REFERENCES auth.users(id),
 body text NOT NULL CHECK(char_length(body)<=2000),revision integer NOT NULL DEFAULT 1,
 deleted_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(parent_id IS DISTINCT FROM id)
);
CREATE INDEX qna_comments_question ON private.qna_comments(question_id,created_at,id);
CREATE INDEX qna_comments_parent ON private.qna_comments(parent_id) WHERE parent_id IS NOT NULL;
ALTER TABLE private.qna_comments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.qna_comments FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.qna_audit ADD COLUMN comment_id uuid REFERENCES private.qna_comments(id);
CREATE FUNCTION private.qna_comment_visible(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.qna_comments c WHERE c.id=_id AND c.deleted_at IS NULL AND
 (c.parent_id IS NULL OR EXISTS(SELECT 1 FROM private.qna_comments p WHERE p.id=c.parent_id AND p.question_id=c.question_id AND p.parent_id IS NULL AND p.deleted_at IS NULL)))
$$;
REVOKE ALL ON FUNCTION private.qna_comment_visible(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.qna_comments(_question_id uuid,_page integer DEFAULT 1) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.qna_questions; total integer; items jsonb;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id;
 IF NOT FOUND OR NOT COALESCE(private.qna_visible(q),false) OR q.hidden OR q.status='draft' THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 SELECT count(*) INTO total FROM private.qna_comments WHERE question_id=q.id AND private.qna_comment_visible(id);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'body',c.body,
 'alias','회원 '||left(replace(c.id::text,'-',''),6),'parentAlias',CASE WHEN c.parent_id IS NOT NULL THEN '회원 '||left(replace(c.parent_id::text,'-',''),6) END,
 'revision',c.revision,'createdAt',c.created_at,'isOwner',c.author_id=auth.uid()) ORDER BY c.created_at,c.id),'[]'::jsonb) INTO items
 FROM (SELECT * FROM private.qna_comments WHERE question_id=q.id AND private.qna_comment_visible(id) ORDER BY created_at,id LIMIT 20 OFFSET (_page-1)*20) c;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20,'canWrite',auth.uid() IS NOT NULL AND q.status='open','closed',q.status='closed');
END $$;
CREATE FUNCTION public.qna_save_comment(_question_id uuid,_comment_id uuid,_parent_id uuid,_body text,_revision integer,_delete boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();q private.qna_questions;c private.qna_comments;p private.qna_comments;payload jsonb;cached jsonb;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body))>2000 OR _delete IS NULL OR (NOT _delete AND (_body !~ '[^[:space:]]' OR char_length(btrim(_body))<1)) OR _revision IS NULL OR _revision<0 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
 payload:=jsonb_build_array(_question_id,_comment_id,_parent_id,btrim(_body),_revision,_delete);
 cached:=private.support_cached_request(_request_id,'qna_comment',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('qna-comment:'||actor::text,0));
 SELECT * INTO q FROM private.qna_questions WHERE id=_question_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 IF NOT _delete THEN
  IF NOT COALESCE(private.qna_visible(q),false) OR q.hidden OR q.status='draft' THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
  IF q.status<>'open' THEN RAISE EXCEPTION 'QNA_CLOSED';END IF;
 END IF;
 IF _parent_id IS NOT NULL THEN
  SELECT * INTO p FROM private.qna_comments WHERE id=_parent_id AND question_id=q.id AND parent_id IS NULL FOR UPDATE;
  IF NOT FOUND OR (NOT _delete AND NOT private.qna_comment_visible(p.id)) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
 END IF;
 IF _comment_id IS NULL THEN
  IF _delete OR _revision<>0 THEN RAISE EXCEPTION 'QNA_INVALID';END IF;
  IF (SELECT count(*) FROM private.qna_comments WHERE author_id=actor AND created_at>now()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'QNA_COMMENT_RATE_LIMIT';END IF;
  INSERT INTO private.qna_comments(question_id,parent_id,author_id,body) VALUES(q.id,_parent_id,actor,btrim(_body)) RETURNING * INTO c;
 ELSE
  SELECT * INTO c FROM private.qna_comments WHERE id=_comment_id AND question_id=q.id AND parent_id IS NOT DISTINCT FROM _parent_id AND author_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'QNA_FORBIDDEN';END IF;
  IF NOT _delete AND NOT private.qna_comment_visible(c.id) THEN RAISE EXCEPTION 'QNA_NOT_FOUND';END IF;
  IF c.revision<>_revision THEN RAISE EXCEPTION 'QNA_CONFLICT';END IF;
  UPDATE private.qna_comments SET body=CASE WHEN _delete THEN '' ELSE btrim(_body) END,deleted_at=CASE WHEN _delete THEN now() END,revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
 END IF;
 INSERT INTO private.qna_audit(actor_id,question_id,comment_id,action,reason) VALUES(actor,q.id,c.id,CASE WHEN _delete THEN 'comment_delete' ELSE 'comment_save' END,'일반 댓글');
 RETURN private.support_finish_request(_request_id,'qna_comment',payload,jsonb_build_object('commentId',c.id,'revision',c.revision));
END $$;
REVOKE ALL ON FUNCTION public.qna_comments(uuid,integer),public.qna_save_comment(uuid,uuid,uuid,text,integer,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.qna_comments(uuid,integer) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.qna_save_comment(uuid,uuid,uuid,text,integer,boolean,uuid) TO authenticated;

-- A private conversation must never become public or move to another counselor by editing its parent.
-- Keep question text editing and the existing official-answer lock unchanged.
CREATE FUNCTION private.qna_discussion_privacy_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF (NEW.visibility IS DISTINCT FROM OLD.visibility OR NEW.recipient_id IS DISTINCT FROM OLD.recipient_id)
 AND EXISTS(SELECT 1 FROM private.qna_comments WHERE question_id=OLD.id) THEN RAISE EXCEPTION 'QNA_DISCUSSION_PRIVACY_LOCKED';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER qna_discussion_privacy_guard BEFORE UPDATE OF visibility,recipient_id ON private.qna_questions FOR EACH ROW EXECUTE FUNCTION private.qna_discussion_privacy_guard();
REVOKE ALL ON FUNCTION private.qna_discussion_privacy_guard() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.notify_question_comment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q private.qna_questions;recipient uuid;parent_owner uuid;assigned_owner uuid;
BEGIN
 SELECT * INTO q FROM private.qna_questions WHERE id=NEW.question_id;
 SELECT author_id INTO parent_owner FROM private.qna_comments WHERE id=NEW.parent_id;
 IF q.visibility='private' THEN SELECT user_id INTO assigned_owner FROM public.tarotists WHERE id=q.recipient_id AND is_active;END IF;
 FOR recipient IN SELECT DISTINCT x FROM unnest(ARRAY[q.author_id,parent_owner,assigned_owner]) x WHERE x IS NOT NULL AND x<>NEW.author_id
 AND (q.visibility='public' OR x=q.author_id OR x=assigned_owner) LOOP
  PERFORM private.reference_notify(recipient,'question-comment:'||NEW.id::text,CASE WHEN recipient=parent_owner THEN 'question_reply' ELSE 'question_comment' END,q.id);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER question_comment_in_app AFTER INSERT ON private.qna_comments FOR EACH ROW EXECUTE FUNCTION private.notify_question_comment();
REVOKE ALL ON FUNCTION private.notify_question_comment() FROM PUBLIC,anon,authenticated,service_role;
-- Fixed-vocabulary notification helper extension follows; no free-form snippets or URLs.
CREATE FUNCTION private.notify_forum_comment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE recipient uuid;post_owner uuid;parent_owner uuid;
BEGIN
 SELECT author_id INTO post_owner FROM private.forum_posts WHERE id=NEW.post_id;
 SELECT author_id INTO parent_owner FROM private.forum_comments WHERE id=NEW.parent_id;
 FOR recipient IN SELECT DISTINCT x FROM unnest(ARRAY[post_owner,parent_owner]) x WHERE x IS NOT NULL AND x<>NEW.author_id LOOP
  PERFORM private.reference_notify(recipient,'forum-comment:'||NEW.id::text,CASE WHEN recipient=parent_owner THEN 'forum_reply' ELSE 'forum_comment' END,NEW.post_id);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER forum_comment_in_app AFTER INSERT ON private.forum_comments FOR EACH ROW EXECUTE FUNCTION private.notify_forum_comment();
REVOKE ALL ON FUNCTION private.notify_forum_comment() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.reference_notify(_recipient uuid,_event_key text,_kind text,_target uuid DEFAULT NULL) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE heading text; path text;
BEGIN
 IF _recipient IS NULL THEN RETURN;END IF;
 CASE _kind
  WHEN 'forum_comment' THEN heading:='내 글에 댓글이 등록됐어요';path:='/community/post/'||_target::text;
  WHEN 'forum_reply' THEN heading:='내 댓글에 답글이 등록됐어요';path:='/community/post/'||_target::text;
  WHEN 'news_comment' THEN heading:='내 소식에 댓글이 등록됐어요';path:='/news/'||_target::text;
  WHEN 'news_reply' THEN heading:='내 댓글에 답글이 등록됐어요';path:='/news/'||_target::text;
  WHEN 'question_comment' THEN heading:='질문에 댓글이 등록됐어요';path:='/questions/'||_target::text;
  WHEN 'question_reply' THEN heading:='댓글에 답글이 등록됐어요';path:='/questions/'||_target::text;
  WHEN 'question_answer' THEN heading:='질문에 답변이 등록됐어요';path:='/questions/'||_target::text;
  WHEN 'onboarding_under_review' THEN heading:='입점 신청 심사를 시작했어요';path:='/counselor-apply';
  WHEN 'onboarding_needs_information' THEN heading:='입점 신청에 보완이 필요해요';path:='/counselor-apply';
  WHEN 'onboarding_approved' THEN heading:='입점 신청이 승인됐어요';path:='/counselor-apply';
  WHEN 'onboarding_rejected' THEN heading:='입점 신청 심사 결과가 도착했어요';path:='/counselor-apply';
  WHEN 'publication_on' THEN heading:='상담사 소개가 공개됐어요';path:='/counselor-profile';
  WHEN 'publication_off' THEN heading:='상담사 소개 공개가 중단됐어요';path:='/counselor-profile';
  ELSE RAISE EXCEPTION 'NOTIFICATION_INVALID';
 END CASE;
 IF path IS NULL THEN RAISE EXCEPTION 'NOTIFICATION_INVALID';END IF;
 INSERT INTO public.notifications(user_id,title,body,type,event_key,destination)
 VALUES(_recipient,heading,'자세한 내용은 해당 화면에서 확인해 주세요.',_kind,_event_key,path)
 ON CONFLICT(user_id,event_key) WHERE event_key IS NOT NULL DO NOTHING;
END $$;
COMMIT;
