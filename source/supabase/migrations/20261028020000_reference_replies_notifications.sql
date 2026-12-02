-- One reply level, protected by the same post/comment visibility as existing news.
-- In-app events are inserted in the originating transaction; no runner or external send.
BEGIN;
ALTER TABLE private.news_comments ADD COLUMN parent_id uuid REFERENCES private.news_comments(id),
 ADD CONSTRAINT news_comment_not_self_parent CHECK(parent_id IS DISTINCT FROM id);
CREATE INDEX news_comments_parent ON private.news_comments(parent_id) WHERE parent_id IS NOT NULL;
CREATE FUNCTION private.news_comment_visible(_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.news_comments c WHERE c.id=_id AND NOT c.hidden AND c.deleted_at IS NULL AND
  (c.parent_id IS NULL OR EXISTS(SELECT 1 FROM private.news_comments p WHERE p.id=c.parent_id AND p.post_id=c.post_id
   AND p.parent_id IS NULL AND NOT p.hidden AND p.deleted_at IS NULL)))
$$;
REVOKE ALL ON FUNCTION private.news_comment_visible(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.news_save_reply(_post_id uuid,_parent_id uuid,_comment_id uuid,_body text,_expected_revision integer,_delete boolean,_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; c private.news_comments; p private.news_comments;
BEGIN
 IF _parent_id IS NULL OR _body IS NULL OR char_length(btrim(_body))>2000 OR _delete IS NULL OR (NOT _delete AND (_body !~ '[^[:space:]]' OR char_length(btrim(_body))<1)) OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_parent_id,_comment_id,btrim(_body),_expected_revision,_delete);
 cached:=private.support_cached_request(_request_id,'news_reply',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('news-comment:'||actor::text,0));
 PERFORM 1 FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 SELECT * INTO p FROM private.news_comments WHERE id=_parent_id AND post_id=_post_id AND parent_id IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF NOT _delete AND (NOT private.news_visible(_post_id) OR NOT private.news_comment_visible(p.id)) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF _comment_id IS NULL THEN
  IF _delete OR _expected_revision<>0 THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
  IF (SELECT count(*) FROM private.news_comments WHERE author_id=actor AND created_at>now()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'NEWS_RATE_LIMIT';END IF;
  INSERT INTO private.news_comments(post_id,parent_id,author_id,body) VALUES(_post_id,_parent_id,actor,btrim(_body)) RETURNING * INTO c;
 ELSE
  SELECT * INTO c FROM private.news_comments WHERE id=_comment_id AND post_id=_post_id AND parent_id=_parent_id AND author_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_FORBIDDEN';END IF;
  IF NOT _delete AND NOT private.news_comment_visible(c.id) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
  IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
  UPDATE private.news_comments SET body=CASE WHEN _delete THEN '' ELSE btrim(_body) END,
   deleted_at=CASE WHEN _delete THEN now() END,revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
 END IF;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,_post_id,c.id,CASE WHEN _delete THEN 'reply_delete' ELSE 'reply_save' END);
 RETURN private.support_finish_request(_request_id,'news_reply',payload,jsonb_build_object('commentId',c.id,'revision',c.revision));
END $$;
REVOKE ALL ON FUNCTION public.news_save_reply(uuid,uuid,uuid,text,integer,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.news_save_reply(uuid,uuid,uuid,text,integer,boolean,uuid) TO authenticated;

ALTER TABLE public.notifications ADD COLUMN event_key text,
 ADD COLUMN destination text,
 ADD CONSTRAINT notifications_event_key_length CHECK(event_key IS NULL OR char_length(event_key) BETWEEN 1 AND 160),
 ADD CONSTRAINT notifications_internal_destination CHECK(destination IS NULL OR
  (event_key IS NOT NULL AND (destination IN ('/counselor-apply','/counselor-profile') OR
   destination ~ '^/(news|questions)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')));
CREATE UNIQUE INDEX notifications_recipient_event ON public.notifications(user_id,event_key) WHERE event_key IS NOT NULL;
-- Ordinary readers can change only read state, never a notification's recipient or content.
REVOKE UPDATE,INSERT ON public.notifications FROM authenticated,anon,PUBLIC;
GRANT UPDATE(read_at) ON public.notifications TO authenticated;
GRANT INSERT(id,user_id,title,body,type,booking_id,read_at,created_at) ON public.notifications TO authenticated;
DROP POLICY IF EXISTS "Admins can view all notifications" ON public.notifications;
CREATE POLICY "Admins can view legacy notifications" ON public.notifications FOR SELECT TO authenticated
 USING(event_key IS NULL AND private.has_role(auth.uid(),'admin'));

-- Closed vocabulary: no caller-supplied body, private excerpt, external URL or actor identity.
CREATE FUNCTION private.reference_notify(_recipient uuid,_event_key text,_kind text,_target uuid DEFAULT NULL) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE heading text; path text;
BEGIN
 IF _recipient IS NULL THEN RETURN;END IF;
 CASE _kind
  WHEN 'news_comment' THEN heading:='내 소식에 댓글이 등록됐어요';path:='/news/'||_target::text;
  WHEN 'news_reply' THEN heading:='내 댓글에 답글이 등록됐어요';path:='/news/'||_target::text;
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
REVOKE ALL ON FUNCTION private.reference_notify(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.notify_news_comment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE recipient uuid; post_owner uuid; parent_owner uuid;
BEGIN
 SELECT author_id INTO post_owner FROM private.counselor_news WHERE id=NEW.post_id;
 SELECT author_id INTO parent_owner FROM private.news_comments WHERE id=NEW.parent_id;
 FOR recipient IN SELECT DISTINCT x FROM unnest(ARRAY[post_owner,parent_owner]) x WHERE x IS NOT NULL AND x<>NEW.author_id LOOP
  PERFORM private.reference_notify(recipient,'news-comment:'||NEW.id::text,CASE WHEN recipient=parent_owner THEN 'news_reply' ELSE 'news_comment' END,NEW.post_id);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER news_comment_in_app AFTER INSERT ON private.news_comments FOR EACH ROW EXECUTE FUNCTION private.notify_news_comment();

CREATE FUNCTION private.notify_question_answer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE recipient uuid;
BEGIN
 SELECT author_id INTO recipient FROM private.qna_questions WHERE id=NEW.question_id;
 IF recipient IS DISTINCT FROM NEW.author_id THEN
  PERFORM private.reference_notify(recipient,'question-answer:'||NEW.id::text,'question_answer',NEW.question_id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER question_answer_in_app AFTER INSERT ON private.qna_answers FOR EACH ROW EXECUTE FUNCTION private.notify_question_answer();

CREATE FUNCTION private.notify_onboarding_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE recipient uuid;
BEGIN
 IF NEW.actor_role='admin' AND NEW.action IN ('under_review','needs_information','approved','rejected') THEN
  SELECT owner_id INTO recipient FROM private.counselor_applications WHERE id=NEW.application_id;
  PERFORM private.reference_notify(recipient,'onboarding:'||NEW.id::text,'onboarding_'||NEW.action);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER onboarding_state_in_app AFTER INSERT ON private.counselor_application_events FOR EACH ROW EXECUTE FUNCTION private.notify_onboarding_state();

CREATE FUNCTION private.notify_counselor_publication() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE recipient uuid;
BEGIN
 SELECT user_id INTO recipient FROM public.tarotists WHERE id=NEW.counselor_id;
 PERFORM private.reference_notify(recipient,'counselor-publication:'||NEW.id::text,CASE WHEN NEW.next_active THEN 'publication_on' ELSE 'publication_off' END);
 RETURN NEW;
END $$;
CREATE TRIGGER counselor_publication_in_app AFTER INSERT ON private.counselor_publication_audit FOR EACH ROW EXECUTE FUNCTION private.notify_counselor_publication();
REVOKE ALL ON FUNCTION private.notify_news_comment(),private.notify_question_answer(),private.notify_onboarding_state(),private.notify_counselor_publication() FROM PUBLIC,anon,authenticated,service_role;

-- Updated public readers/mutations below keep legacy signatures and request namespaces.

CREATE OR REPLACE FUNCTION private.news_json(_row private.counselor_news,_manage boolean) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('id',_row.id,'counselorId',_row.counselor_id,'counselorName',(SELECT name FROM public.tarotists WHERE id=_row.counselor_id),
 'title',CASE WHEN _manage THEN _row.title ELSE _row.published_title END,'body',CASE WHEN _manage THEN _row.body ELSE _row.published_body END,
 'createdAt',_row.created_at,'publishedAt',_row.published_at,
 'reactionCount',(SELECT count(*) FROM private.news_reactions WHERE target_kind='post' AND target_id=_row.id),
 'liked',EXISTS(SELECT 1 FROM private.news_reactions WHERE target_kind='post' AND target_id=_row.id AND actor_id=auth.uid()),
 'commentCount',(SELECT count(*) FROM private.news_comments WHERE post_id=_row.id AND private.news_comment_visible(id))) ||
 CASE WHEN _manage THEN jsonb_build_object('revision',_row.revision,'publicationRevision',_row.publication_revision,'hidden',_row.hidden,'published',_row.published_at IS NOT NULL) ELSE '{}'::jsonb END
$$;
CREATE OR REPLACE FUNCTION public.news_get_post(_post_id uuid,_page integer DEFAULT 1,_manage boolean DEFAULT false) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE n private.counselor_news; comments jsonb;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _manage IS NULL THEN RAISE EXCEPTION 'NEWS_INVALID'; END IF;
 IF (CASE WHEN _manage THEN NOT private.news_manage(_post_id) ELSE NOT private.news_visible(_post_id) END) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND'; END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'parentAlias',CASE WHEN c.parent_id IS NOT NULL THEN '회원 '||left(replace(c.parent_id::text,'-',''),6) END,'body',c.body,'alias','회원 '||left(replace(c.id::text,'-',''),6),
 'createdAt',c.created_at,'revision',c.revision,'canEdit',c.author_id=auth.uid(),'hidden',c.hidden,
 'reactionCount',(SELECT count(*) FROM private.news_reactions WHERE target_kind='comment' AND target_id=c.id),
 'liked',EXISTS(SELECT 1 FROM private.news_reactions WHERE target_kind='comment' AND target_id=c.id AND actor_id=auth.uid())) ORDER BY c.created_at,c.id),'[]') INTO comments
 FROM (SELECT * FROM private.news_comments WHERE post_id=_post_id AND private.news_comment_visible(id) ORDER BY created_at,id LIMIT 20 OFFSET (_page-1)*20) c;
 RETURN jsonb_build_object('post',private.news_json(n,_manage),'comments',comments,'page',_page,'size',20);
END $$;
CREATE OR REPLACE FUNCTION public.news_save_comment(_post_id uuid,_comment_id uuid,_body text,_expected_revision integer,_delete boolean,_request_id uuid) RETURNS jsonb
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
  IF NOT _delete AND NOT private.news_comment_visible(c.id) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
  IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'NEWS_CONFLICT';END IF;
  UPDATE private.news_comments SET body=CASE WHEN _delete THEN '' ELSE btrim(_body) END,deleted_at=CASE WHEN _delete THEN now() END,revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;
 END IF;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,_post_id,c.id,CASE WHEN _delete THEN 'comment_delete' ELSE 'comment_save' END);
 RETURN private.support_finish_request(_request_id,'news_comment',payload,jsonb_build_object('commentId',c.id,'revision',c.revision));
END $$;
CREATE OR REPLACE FUNCTION public.news_set_reaction(_post_id uuid,_target_kind text,_target_id uuid,_liked boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); n private.counselor_news;
BEGIN
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 IF _liked IS NULL OR _target_kind IS NULL OR _target_kind NOT IN ('post','comment') OR NOT private.news_visible(_post_id) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF (_target_kind='post' AND _target_id IS DISTINCT FROM _post_id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.news_comments WHERE id=_target_id AND post_id=_post_id AND private.news_comment_visible(id))) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 IF _liked THEN INSERT INTO private.news_reactions VALUES(actor,_post_id,_target_kind,_target_id) ON CONFLICT DO NOTHING;
 ELSE DELETE FROM private.news_reactions WHERE actor_id=actor AND target_kind=_target_kind AND target_id=_target_id;END IF;
 RETURN jsonb_build_object('liked',_liked);
END $$;
CREATE OR REPLACE FUNCTION public.news_report(_post_id uuid,_target_kind text,_target_id uuid,_reason text,_detail text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user(); payload jsonb; cached jsonb; report_id uuid; snapshot text; n private.counselor_news;
BEGIN
 IF _reason IS NULL OR _reason NOT IN ('privacy','abuse','spam','other') OR _detail IS NULL OR char_length(btrim(_detail)) NOT BETWEEN 5 AND 500 OR _detail !~ '[^[:space:]]' OR _target_kind IS NULL OR _target_kind NOT IN ('post','comment') THEN RAISE EXCEPTION 'NEWS_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_target_kind,_target_id,_reason,btrim(_detail));cached:=private.support_cached_request(_request_id,'news_report',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('news-report:'||actor::text,0));
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 IF NOT private.news_visible(_post_id) OR (_target_kind='post' AND _target_id IS DISTINCT FROM _post_id) OR (_target_kind='comment' AND NOT EXISTS(SELECT 1 FROM private.news_comments WHERE id=_target_id AND post_id=_post_id AND private.news_comment_visible(id))) THEN RAISE EXCEPTION 'NEWS_NOT_FOUND';END IF;
 SELECT id INTO report_id FROM private.news_reports WHERE reporter_id=actor AND target_kind=_target_kind AND target_id=_target_id;
 IF report_id IS NULL THEN
  IF (SELECT count(*) FROM private.news_reports WHERE reporter_id=actor AND created_at>now()-interval '24 hours')>=5 THEN RAISE EXCEPTION 'NEWS_RATE_LIMIT';END IF;
  IF _target_kind='post' THEN snapshot:=n.published_title||E'\n'||n.published_body;
  ELSE SELECT body INTO snapshot FROM private.news_comments WHERE id=_target_id AND post_id=_post_id;END IF;
  INSERT INTO private.news_reports(reporter_id,post_id,target_kind,target_id,reason,detail,reported_text) VALUES(actor,_post_id,_target_kind,_target_id,_reason,btrim(_detail),snapshot) RETURNING id INTO report_id;
 END IF;
 RETURN private.support_finish_request(_request_id,'news_report',payload,jsonb_build_object('received',true,'reportId',report_id));
END $$;
COMMIT;
