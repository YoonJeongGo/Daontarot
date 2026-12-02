-- 163. Existing authored choice engine + video publication, without external calls.
-- Historical migrations, video progress and unlinked play records stay intact.
BEGIN;
CREATE TABLE private.play_choice_versions (
 content_key text NOT NULL REFERENCES private.play_catalog(key), version integer NOT NULL CHECK(version>0),
 content jsonb NOT NULL CHECK(jsonb_typeof(content)='object' AND jsonb_typeof(content->'steps')='array' AND jsonb_array_length(content->'steps')=3),
 PRIMARY KEY(content_key,version)
);
ALTER TABLE private.play_choice_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.play_choice_versions FROM PUBLIC,anon,authenticated,service_role;
-- Seed is generated from src/lib/choice-content-v1.json; regression compares full JSON.
INSERT INTO private.play_choice_versions(content_key,version,content) VALUES
 ('relationship',1,'{"description":"상대의 속마음을 맞히는 대신, 내가 원하는 관계를 살펴봐요.","steps":[{"question":"요즘 관계에서 가장 바라는 것은 무엇인가요?","options":["편하게 이야기하기","혼자 쉴 시간","함께할 약속"],"reflections":["대화할 시간을 짧게 제안해 보세요.","내가 쉬어야 하는 시간을 구체적으로 알려 보세요.","서로 가능한 작은 약속부터 정해 보세요."]},{"question":"내가 먼저 할 수 있는 행동은 무엇인가요?","options":["내 느낌 말하기","상대 말 듣기","서두르지 않기"],"reflections":["''나는 이렇게 느꼈어''로 시작해 보세요.","답을 준비하기 전에 상대의 말을 끝까지 들어 보세요.","지금 답하기 어렵다면 다시 이야기할 시간을 정해 보세요."]},{"question":"대화 뒤에 나를 어떻게 돌볼까요?","options":["가볍게 걷기","좋았던 점 떠올리기","충분히 쉬기"],"reflections":["짧은 산책으로 내 몸의 긴장을 풀어 주세요.","잘한 행동 한 가지를 스스로 인정해 주세요.","대화의 결론과 별개로 휴식을 챙겨 주세요."]}]}'::jsonb),
 ('forest-story',1,'{"description":"바람의 숲에서 세 번의 갈림길을 만나세요.","steps":[{"question":"숲 입구에 도착했어요. 어느 길로 갈까요?","options":["햇빛이 비치는 길","작은 시냇가","벤치가 있는 길"],"reflections":["새로운 시도를 향한 첫걸음을 골랐어요.","천천히 둘러보는 길을 골랐어요.","쉬어 갈 자리를 먼저 찾았어요."]},{"question":"숲의 안내자가 물건 하나를 건넵니다.","options":["작은 지도","빈 수첩","물 한 병"],"reflections":["내일 할 일을 하나만 정해 보세요.","지금 떠오르는 생각 한 줄을 적어 보세요.","오늘 필요한 기본적인 돌봄을 챙겨 보세요."]},{"question":"돌아오는 길, 무엇을 남길까요?","options":["고마운 인사","발자국","조용한 미소"],"reflections":["도움을 준 사람에게 짧게 감사해 보세요.","완벽하지 않아도 시도한 흔적은 남아요.","작은 만족을 느끼는 순간도 소중해요."]}]}'::jsonb),
 ('night-story',1,'{"description":"별빛 아래를 걸으며 오늘을 마무리해요.","steps":[{"question":"오늘 밤 가장 필요한 것은 무엇인가요?","options":["조용한 시간","따뜻한 이야기","가벼운 정리"],"reflections":["잠시 알림을 내려놓고 나만의 시간을 가져요.","편안한 사람에게 안부를 전해 보세요.","오늘의 할 일은 여기까지여도 괜찮아요."]},{"question":"별빛 우체통에 무엇을 넣을까요?","options":["오늘의 고마움","내일의 작은 계획","아쉬웠던 마음"],"reflections":["고마웠던 장면을 한 가지 떠올려요.","내일 시작할 일을 작게 나눠 보세요.","아쉬운 마음을 느낀 나를 탓하지 않아요."]},{"question":"집으로 돌아가기 전 무엇을 할까요?","options":["천천히 숨 쉬기","몸 가볍게 풀기","하늘 한 번 보기"],"reflections":["편한 속도로 호흡을 몇 번 이어 가요.","무리가 없는 만큼 몸을 움직여요.","화면 밖의 풍경을 잠깐 바라봐요."]}]}'::jsonb),
 ('small-luck',1,'{"description":"미래를 예측하지 않고, 내가 만들 수 있는 작은 기회를 찾아요.","steps":[{"question":"내일 조금 바꿔 보고 싶은 것은 무엇인가요?","options":["아침 시작","사람과의 인사","미뤄 둔 일"],"reflections":["아침에 나를 위한 5분을 만들어 봐요.","가벼운 인사 하나로 하루를 열어 봐요.","미룬 일의 첫 단계만 시작해 봐요."]},{"question":"도전의 크기를 골라 주세요.","options":["아주 작게","익숙한 만큼","조금 새롭게"],"reflections":["오늘 할 수 있을 만큼 작아도 충분해요.","이미 잘하는 행동을 한 번 더 해봐요.","부담 없이 되돌릴 수 있는 시도를 골라요."]},{"question":"시도한 뒤 무엇을 기억할까요?","options":["시작한 용기","새로 알게 된 점","나에게 맞는 속도"],"reflections":["결과와 별개로 시작한 행동을 기억해요.","다음에 활용할 작은 배움을 챙겨요.","다른 사람과 비교하지 않고 내 속도를 찾아요."]}]}'::jsonb);
CREATE FUNCTION private.reject_choice_version_change() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'PLAY_CHOICE_VERSION_IMMUTABLE'; END $$;
CREATE TRIGGER play_choice_version_immutable BEFORE UPDATE OR DELETE ON private.play_choice_versions FOR EACH ROW EXECUTE FUNCTION private.reject_choice_version_change();

ALTER TABLE private.video_catalog ADD COLUMN choice_content_key text, ADD COLUMN choice_content_version integer,
 ADD CONSTRAINT video_choice_version_fk FOREIGN KEY(choice_content_key,choice_content_version) REFERENCES private.play_choice_versions(content_key,version),
 ADD CONSTRAINT video_choice_pair CHECK((choice_content_key IS NULL)=(choice_content_version IS NULL));
ALTER TABLE private.video_audit ADD COLUMN before_state jsonb, ADD COLUMN after_state jsonb;
ALTER TABLE private.video_audit DROP CONSTRAINT video_audit_action_check;
ALTER TABLE private.video_audit ADD CONSTRAINT video_audit_action_check CHECK(action IN('create','edit','publish','unpublish','link'));
ALTER TABLE private.play_sessions ADD COLUMN choice_version integer,
 ADD COLUMN origin_video_id uuid REFERENCES private.video_catalog(id), ADD COLUMN origin_publication_revision integer,
 ADD COLUMN origin_execution_id uuid,
 ADD CONSTRAINT play_choice_version_fk FOREIGN KEY(content_key,choice_version) REFERENCES private.play_choice_versions(content_key,version),
 ADD CONSTRAINT play_video_origin_complete CHECK(
  (origin_video_id IS NULL AND origin_publication_revision IS NULL AND origin_execution_id IS NULL) OR
  (origin_video_id IS NOT NULL AND origin_publication_revision IS NOT NULL AND origin_publication_revision>0 AND origin_execution_id IS NOT NULL AND choice_version IS NOT NULL));
CREATE UNIQUE INDEX play_video_execution_owner ON private.play_sessions(owner_id,origin_execution_id) WHERE origin_execution_id IS NOT NULL;

CREATE FUNCTION private.video_choice_available(_v private.video_catalog,_key text,_version integer,_publication integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(_v.published_snapshot IS NOT NULL AND _v.publication_revision=_publication
 AND _v.published_snapshot->>'choiceContentKey'=_key AND (_v.published_snapshot->>'choiceContentVersion')::integer=_version
 AND EXISTS(SELECT 1 FROM private.play_catalog c JOIN private.play_choice_versions x ON x.content_key=c.key AND x.version=_version
 WHERE c.key=_key AND c.engine='choice' AND c.enabled AND c.visible AND c.availability='ready'),false)
$$;
CREATE FUNCTION private.play_choice_json(_key text,_version integer,_state jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('key',x.content_key,'version',x.version,'content',x.content,
  'completed',jsonb_array_length(_state->'answers')=3,
  'result',COALESCE((SELECT jsonb_agg(x.content->'steps'->((a.ordinality-1)::integer)->'reflections'->((a.value::text)::integer) ORDER BY a.ordinality)
   FROM jsonb_array_elements(_state->'answers') WITH ORDINALITY a),'[]'::jsonb))
 FROM private.play_choice_versions x WHERE x.content_key=_key AND x.version=_version AND private.play_valid_state(_key,_state)
$$;
CREATE OR REPLACE FUNCTION private.video_json(_v private.video_catalog,_manage boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN _manage THEN
  jsonb_build_object('id',_v.id,'title',_v.title,'introduction',_v.introduction,'assetKey',_v.asset_key,
   'durationMs',a.duration_ms,'isTest',a.is_test,'rightsConfirmed',_v.rights_confirmed,
   'revision',_v.revision,'published',_v.published_snapshot IS NOT NULL,
   'publishedRevision',_v.published_revision,'publicationRevision',_v.publication_revision,
   'choiceContentKey',_v.choice_content_key,'choiceContentVersion',_v.choice_content_version,
   'publishedChoiceContentKey',_v.published_snapshot->>'choiceContentKey',
   'publishedChoiceContentVersion',(_v.published_snapshot->>'choiceContentVersion')::integer,
   'choiceAvailable',EXISTS(SELECT 1 FROM private.play_catalog c WHERE c.key=_v.choice_content_key AND c.engine='choice' AND c.enabled AND c.visible AND c.availability='ready'))
 ELSE _v.published_snapshot||jsonb_build_object('id',_v.id,'publishedRevision',_v.published_revision,'publicationRevision',_v.publication_revision,
   'choiceContentKey',_v.published_snapshot->>'choiceContentKey','choiceContentVersion',(_v.published_snapshot->>'choiceContentVersion')::integer,
   'choiceAvailable',private.video_choice_available(_v,_v.published_snapshot->>'choiceContentKey',(_v.published_snapshot->>'choiceContentVersion')::integer,_v.publication_revision)) END
 FROM private.video_assets a WHERE a.key=_v.asset_key
$$;
CREATE FUNCTION public.video_choice_options() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 PERFORM private.support_require_admin();
 SELECT COALESCE(jsonb_agg(jsonb_build_object('key',c.key,'title',c.title,'introduction',c.introduction,'contentVersion',x.version,'content',x.content) ORDER BY c.sort_order,c.key),'[]'::jsonb)
 INTO items FROM private.play_catalog c JOIN LATERAL(SELECT version,content FROM private.play_choice_versions WHERE content_key=c.key ORDER BY version DESC LIMIT 1)x ON true
 WHERE c.engine='choice' AND c.enabled AND c.visible AND c.availability='ready';
 RETURN jsonb_build_object('items',items);
END $$;
CREATE FUNCTION public.video_choice_link_save(_video_id uuid,_choice_key text,_expected_revision integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;c private.play_catalog;ver integer;payload jsonb;cached jsonb;previous jsonb;result jsonb;
BEGIN
 actor:=private.support_require_admin();
 IF _video_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'VIDEO_INVALID';END IF;
 payload:=jsonb_build_array(_video_id,_choice_key,_expected_revision,_reason);
 cached:=private.support_cached_request(_request_id,'video_choice_link_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO v FROM private.video_catalog WHERE id=_video_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
 IF v.revision<>_expected_revision THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
 IF _choice_key IS NOT NULL THEN
  SELECT * INTO c FROM private.play_catalog WHERE key=_choice_key FOR SHARE;
  SELECT max(version) INTO ver FROM private.play_choice_versions WHERE content_key=_choice_key;
  IF c.key IS NULL OR c.engine<>'choice' OR NOT c.enabled OR NOT c.visible OR c.availability<>'ready' OR ver IS NULL THEN RAISE EXCEPTION 'VIDEO_CHOICE_UNAVAILABLE';END IF;
 END IF;
 previous:=private.video_json(v,true);
 UPDATE private.video_catalog SET choice_content_key=_choice_key,choice_content_version=ver,revision=revision+1,updated_at=now() WHERE id=v.id RETURNING * INTO v;
 result:=private.video_json(v,true);
 INSERT INTO private.video_audit(actor_id,video_id,action,reason,revision,publication_revision,before_state,after_state)
 VALUES(actor,v.id,'link',btrim(_reason),v.revision,v.publication_revision,previous,result);
 RETURN private.support_finish_request(_request_id,'video_choice_link_save',payload,result);
END $$;
CREATE OR REPLACE FUNCTION public.video_publish(_id uuid,_publish boolean,_expected_revision integer,
 _expected_publication_revision integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;a private.video_assets;c private.play_catalog;payload jsonb;cached jsonb;result jsonb;previous jsonb;
BEGIN
 actor:=private.support_require_admin();
 IF _publish IS NULL OR _expected_revision IS NULL OR _expected_publication_revision IS NULL
  OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'VIDEO_INVALID';END IF;
 payload:=jsonb_build_array(_id,_publish,_expected_revision,_expected_publication_revision,_reason);
 cached:=private.support_cached_request(_request_id,'video_publish',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO v FROM private.video_catalog WHERE id=_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
 IF v.revision<>_expected_revision OR v.publication_revision<>_expected_publication_revision THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
 IF _publish AND NOT v.rights_confirmed THEN RAISE EXCEPTION 'VIDEO_RIGHTS_REQUIRED';END IF;
 IF _publish AND v.choice_content_key IS NOT NULL THEN
  SELECT * INTO c FROM private.play_catalog WHERE key=v.choice_content_key FOR SHARE;
  IF c.key IS NULL OR c.engine<>'choice' OR NOT c.enabled OR NOT c.visible OR c.availability<>'ready'
   OR NOT EXISTS(SELECT 1 FROM private.play_choice_versions WHERE content_key=c.key AND version=v.choice_content_version) THEN RAISE EXCEPTION 'VIDEO_CHOICE_UNAVAILABLE';END IF;
 END IF;
 previous:=private.video_json(v,true);
 SELECT * INTO a FROM private.video_assets WHERE key=v.asset_key;
 UPDATE private.video_catalog SET published_snapshot=CASE WHEN _publish THEN
  jsonb_build_object('title',v.title,'introduction',v.introduction,'mediaPath',a.media_path,'durationMs',a.duration_ms,'isTest',a.is_test,
   'choiceContentKey',v.choice_content_key,'choiceContentVersion',v.choice_content_version)
  ELSE NULL END,published_revision=CASE WHEN _publish THEN v.revision ELSE published_revision END,
  publication_revision=publication_revision+1,updated_at=now() WHERE id=_id RETURNING * INTO v;
 result:=private.video_json(v,true);
 INSERT INTO private.video_audit(actor_id,video_id,action,reason,revision,publication_revision,before_state,after_state)
  VALUES(actor,v.id,CASE WHEN _publish THEN 'publish' ELSE 'unpublish' END,btrim(_reason),v.revision,v.publication_revision,previous,result);
 RETURN private.support_finish_request(_request_id,'video_publish',payload,result);
END $$;
CREATE OR REPLACE FUNCTION private.play_session_json(_s private.play_sessions) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_s.id,'contentKey',_s.content_key,'state',_s.state,'revision',_s.revision,'createdAt',_s.created_at,'updatedAt',_s.updated_at,
 'choice',private.play_choice_json(_s.content_key,COALESCE(_s.choice_version,1),_s.state),
 'videoOrigin',CASE WHEN _s.origin_video_id IS NULL THEN NULL ELSE
  (SELECT jsonb_build_object('videoId',_s.origin_video_id,'publicationRevision',_s.origin_publication_revision,'executionId',_s.origin_execution_id,
   'contentVersion',_s.choice_version,'available',private.video_choice_available(v,_s.content_key,_s.choice_version,_s.origin_publication_revision),
   'title',CASE WHEN v.published_snapshot IS NOT NULL THEN v.published_snapshot->>'title' ELSE NULL END) FROM private.video_catalog v WHERE v.id=_s.origin_video_id) END)
$$;
CREATE FUNCTION public.video_choice_context(_video_id uuid,_key text,_record_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;c private.play_catalog;s private.play_sessions;ver integer;body jsonb;available boolean;reason text;
BEGIN
 actor:=private.support_require_user();
 IF _video_id IS NULL OR _key IS NULL OR NOT EXISTS(SELECT 1 FROM private.play_choice_versions WHERE content_key=_key) THEN RAISE EXCEPTION 'VIDEO_CHOICE_INVALID';END IF;
 SELECT * INTO v FROM private.video_catalog WHERE id=_video_id;
 SELECT * INTO c FROM private.play_catalog WHERE key=_key;
 IF _record_id IS NOT NULL THEN
  SELECT * INTO s FROM private.play_sessions WHERE id=_record_id AND owner_id=actor AND deleted_at IS NULL AND origin_video_id=_video_id AND content_key=_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
  ver:=s.choice_version;
  available:=private.video_choice_available(v,_key,ver,s.origin_publication_revision);
 ELSE
  ver:=CASE WHEN v.published_snapshot->>'choiceContentKey'=_key THEN (v.published_snapshot->>'choiceContentVersion')::integer ELSE NULL END;
  available:=private.video_choice_available(v,_key,ver,v.publication_revision);
  IF available THEN
   SELECT * INTO s FROM private.play_sessions WHERE owner_id=actor AND origin_video_id=_video_id AND content_key=_key AND choice_version=ver
    AND origin_publication_revision=v.publication_revision AND deleted_at IS NULL ORDER BY updated_at DESC,id DESC LIMIT 1;
  END IF;
 END IF;
 IF ver IS NOT NULL THEN SELECT content INTO body FROM private.play_choice_versions WHERE content_key=_key AND version=ver;END IF;
 reason:=CASE WHEN available THEN NULL WHEN v.id IS NULL OR v.published_snapshot IS NULL THEN 'VIDEO_UNAVAILABLE'
  WHEN v.published_snapshot->>'choiceContentKey' IS DISTINCT FROM _key THEN 'LINK_CHANGED'
  WHEN NOT c.enabled OR NOT c.visible OR c.availability<>'ready' THEN 'CONTENT_UNAVAILABLE' ELSE 'VERSION_CHANGED' END;
 RETURN jsonb_build_object('actorId',actor,'video',CASE WHEN v.published_snapshot IS NOT NULL THEN private.video_json(v,false) ELSE NULL END,
  'item',CASE WHEN c.enabled AND c.visible AND c.availability='ready' THEN private.play_catalog_json(c,false) ELSE NULL END,
  'content',body,'contentVersion',ver,'available',available,'unavailableReason',reason,
  'latestRecord',CASE WHEN s.id IS NOT NULL THEN private.play_session_json(s) ELSE NULL END);
END $$;
CREATE FUNCTION public.video_choice_save_session(_id uuid,_video_id uuid,_video_publication_revision integer,_key text,_content_version integer,
 _execution_id uuid,_state jsonb,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;c private.play_catalog;s private.play_sessions;payload jsonb;cached jsonb;
BEGIN
 actor:=private.support_require_user();
 IF _video_id IS NULL OR _video_publication_revision IS NULL OR _video_publication_revision<1 OR _key IS NULL OR _content_version IS NULL
  OR _execution_id IS NULL OR _expected_revision IS NULL OR _expected_revision<0 OR NOT private.play_valid_state(_key,_state)
  OR NOT EXISTS(SELECT 1 FROM private.play_choice_versions WHERE content_key=_key AND version=_content_version) THEN RAISE EXCEPTION 'VIDEO_CHOICE_INVALID';END IF;
 payload:=jsonb_build_array(_id,_video_id,_video_publication_revision,_key,_content_version,_execution_id,_state,_expected_revision);
 cached:=private.support_cached_request(_request_id,'video_choice_save_session',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:play:owner:'||actor::text,0));
 IF _id IS NOT NULL THEN
  SELECT * INTO s FROM private.play_sessions WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
  IF s.revision<>_expected_revision OR s.content_key<>_key OR s.choice_version IS DISTINCT FROM _content_version
   OR s.origin_video_id IS DISTINCT FROM _video_id OR s.origin_publication_revision IS DISTINCT FROM _video_publication_revision
   OR s.origin_execution_id IS DISTINCT FROM _execution_id THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
 ELSE
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
  IF EXISTS(SELECT 1 FROM private.play_sessions WHERE owner_id=actor AND origin_execution_id=_execution_id) THEN RAISE EXCEPTION 'PLAY_EXECUTION_CONFLICT';END IF;
  IF (SELECT count(*) FROM private.play_sessions WHERE owner_id=actor AND deleted_at IS NULL)>=100 THEN RAISE EXCEPTION 'PLAY_RECORD_LIMIT';END IF;
 END IF;
 SELECT * INTO v FROM private.video_catalog WHERE id=_video_id FOR SHARE;
 SELECT * INTO c FROM private.play_catalog WHERE key=_key FOR SHARE;
 IF NOT private.video_choice_available(v,_key,_content_version,_video_publication_revision) THEN RAISE EXCEPTION 'VIDEO_CHOICE_UNAVAILABLE';END IF;
 IF _id IS NULL THEN
  INSERT INTO private.play_sessions(owner_id,content_key,state,choice_version,origin_video_id,origin_publication_revision,origin_execution_id)
   VALUES(actor,_key,_state,_content_version,_video_id,_video_publication_revision,_execution_id) RETURNING * INTO s;
 ELSE
  UPDATE private.play_sessions SET state=_state,revision=revision+1,updated_at=now() WHERE id=s.id RETURNING * INTO s;
 END IF;
 RETURN private.support_finish_request(_request_id,'video_choice_save_session',payload,private.play_session_json(s));
END $$;
CREATE OR REPLACE FUNCTION public.play_save_session(_id uuid,_key text,_state jsonb,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;c private.play_catalog;s private.play_sessions;payload jsonb;cached jsonb;ver integer;
BEGIN
 actor:=private.support_require_user();
 IF _key IS NULL OR _expected_revision IS NULL OR _expected_revision<0 OR NOT private.play_valid_state(_key,_state) THEN RAISE EXCEPTION 'PLAY_INVALID';END IF;
 payload:=jsonb_build_array(_id,_key,_state,_expected_revision);cached:=private.support_cached_request(_request_id,'play_save_session',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO c FROM private.play_catalog WHERE key=_key FOR SHARE;
 IF NOT FOUND OR NOT c.enabled OR NOT c.visible OR c.availability<>'ready' THEN RAISE EXCEPTION 'PLAY_UNAVAILABLE';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:play:owner:'||actor::text,0));
 IF _id IS NULL THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
  IF (SELECT count(*) FROM private.play_sessions WHERE owner_id=actor AND deleted_at IS NULL)>=100 THEN RAISE EXCEPTION 'PLAY_RECORD_LIMIT';END IF;
  -- The unchanged generic input contract uses the existing authored v1 engine.
  SELECT version INTO ver FROM private.play_choice_versions WHERE content_key=_key AND version=1;
  INSERT INTO private.play_sessions(owner_id,content_key,state,choice_version) VALUES(actor,_key,_state,ver) RETURNING * INTO s;
 ELSE
  SELECT * INTO s FROM private.play_sessions WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
  IF s.origin_video_id IS NOT NULL THEN RAISE EXCEPTION 'PLAY_LINKED_CONTEXT_REQUIRED';END IF;
  IF s.content_key<>_key OR s.revision<>_expected_revision THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
  UPDATE private.play_sessions SET state=_state,revision=revision+1,updated_at=now(),
   choice_version=COALESCE(choice_version,(SELECT min(version) FROM private.play_choice_versions WHERE content_key=_key)) WHERE id=s.id RETURNING * INTO s;
 END IF;
 RETURN private.support_finish_request(_request_id,'play_save_session',payload,private.play_session_json(s));
END $$;
CREATE OR REPLACE FUNCTION public.play_delete_session(_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;s private.play_sessions;payload jsonb;cached jsonb;
BEGIN
 actor:=private.support_require_user();payload:=jsonb_build_array(_id,_expected_revision);
 cached:=private.support_cached_request(_request_id,'play_delete_session',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:play:owner:'||actor::text,0));
 SELECT * INTO s FROM private.play_sessions WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
 IF _expected_revision IS NULL OR s.revision<>_expected_revision THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
 UPDATE private.play_sessions SET deleted_at=now(),state='{}',revision=revision+1,updated_at=now() WHERE id=s.id;
 -- Keep execution/request identifiers as tombstones, never the personal answers.
 UPDATE private.support_requests SET payload=jsonb_build_object('deletedPlaySession',s.id),response=jsonb_build_object('deleted',true)
  WHERE actor_id=actor AND operation IN('play_save_session','video_choice_save_session') AND response->>'id'=s.id::text;
 RETURN private.support_finish_request(_request_id,'play_delete_session',payload,jsonb_build_object('deleted',true));
END $$;
CREATE OR REPLACE FUNCTION public.video_audit_list(_video_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 PERFORM private.support_require_admin();
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',x.id,'action',x.action,'reason',x.reason,'createdAt',x.created_at,
  'revision',x.revision,'publicationRevision',x.publication_revision,'actorId',x.actor_id,'beforeState',x.before_state,'afterState',x.after_state) ORDER BY x.id DESC),'[]') INTO items
 FROM (SELECT * FROM private.video_audit WHERE video_id=_video_id ORDER BY id DESC LIMIT 100)x;
 RETURN jsonb_build_object('items',items);
END $$;
REVOKE ALL ON FUNCTION private.reject_choice_version_change(),private.video_choice_available(private.video_catalog,text,integer,integer),
 private.play_choice_json(text,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.video_choice_options(),public.video_choice_link_save(uuid,text,integer,text,uuid),public.video_choice_context(uuid,text,uuid),
 public.video_choice_save_session(uuid,uuid,integer,text,integer,uuid,jsonb,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.video_choice_options(),public.video_choice_link_save(uuid,text,integer,text,uuid),public.video_choice_context(uuid,text,uuid),
 public.video_choice_save_session(uuid,uuid,integer,text,integer,uuid,jsonb,integer,uuid) TO authenticated;
COMMIT;
