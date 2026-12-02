-- Daon authored play/choice content. No external model, video, money or reward.
-- Requires support request helpers; existing applied migrations remain immutable.
BEGIN;
CREATE TABLE private.play_catalog (
 key text PRIMARY KEY CHECK(key ~ '^[a-z0-9-]{2,40}$'),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 40),
 introduction text NOT NULL CHECK(char_length(introduction) BETWEEN 1 AND 180),
 category text NOT NULL CHECK(category IN ('game','story','reflection','question','video','ai','fortune','benefit','community')),
 engine text NOT NULL CHECK(engine IN ('2048','tower','choice','questions','unavailable')),
 availability text NOT NULL CHECK(availability IN ('ready','not_implemented','provider_unconfigured','rights_missing','policy_required')),
 enabled boolean NOT NULL DEFAULT false, visible boolean NOT NULL DEFAULT false,
 sort_order integer NOT NULL DEFAULT 0, revision integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(NOT enabled OR availability='ready'), CHECK(NOT visible OR enabled)
);
-- These are original Daon labels. The 16 reference mappings live in documentation,
-- not in customer-facing titles, description, IDs or hidden DOM.
INSERT INTO private.play_catalog(key,title,introduction,category,engine,availability,enabled,visible,sort_order) VALUES
 ('relationship','마음 한 걸음','선택한 답을 따라 관계에서 내가 바라는 것을 정리해요.','reflection','choice','ready',true,true,1),
 ('forest-story','바람의 숲','숲길의 세 갈림길에서 오늘의 작은 행동을 골라요.','story','choice','ready',true,true,2),
 ('night-story','별빛 산책','늦은 밤의 선택을 따라 마음을 쉬게 할 방법을 찾아요.','story','choice','ready',true,true,3),
 ('paid-question','상담 질문','상담사에게 질문하고 답변을 받아요.','question','unavailable','policy_required',false,false,4),
 ('small-luck','작은 행운','세 번의 선택으로 내일 시도할 작은 일을 골라요.','story','choice','ready',true,true,5),
 ('wishes','소원 모음','바라는 일을 적고 마음을 나눠요.','community','unavailable','not_implemented',false,false,6),
 ('daily-fortune','오늘의 운세','오늘의 흐름을 돌아보는 운세 콘텐츠예요.','fortune','unavailable','not_implemented',false,false,7),
 ('compatibility','관계 궁합','두 사람의 관계를 돌아봐요.','reflection','unavailable','not_implemented',false,false,8),
 ('ai-companion','AI 마음 대화','AI와 고민을 정리하는 대화예요.','ai','unavailable','provider_unconfigured',false,false,9),
 ('ai-reflection','AI 생활 대화','AI와 일상의 선택을 정리해요.','ai','unavailable','provider_unconfigured',false,false,10),
 ('video-library','다온 영상','권리가 확인된 영상 콘텐츠를 감상해요.','video','unavailable','rights_missing',false,false,11),
 ('predictions','상담사 전망','상담사의 의견과 전망을 읽어요.','community','unavailable','not_implemented',false,false,12),
 ('attendance','출석 모음','출석과 참여 기록을 확인해요.','benefit','unavailable','policy_required',false,false,13),
 ('questions','고민 상담','무료 질문을 남기고 상담사들의 답변을 읽어요.','question','questions','ready',true,true,14),
 ('tower','균형 탑','움직이는 블록을 겹쳐 탑을 쌓아요.','game','tower','ready',true,true,15),
 ('2048','숫자 모으기','같은 숫자를 합쳐 2048에 도전해요.','game','2048','ready',true,true,16);
CREATE TABLE private.play_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id),
 content_key text NOT NULL REFERENCES private.play_catalog(key), state jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 1, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.play_sessions(owner_id,updated_at DESC,id);
CREATE TABLE private.play_catalog_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL REFERENCES auth.users(id),
 content_key text NOT NULL REFERENCES private.play_catalog(key), reason text NOT NULL,
 before_state jsonb NOT NULL, after_state jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.play_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.play_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.play_catalog_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.play_catalog,private.play_sessions,private.play_catalog_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.play_catalog_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.play_catalog_json(_c private.play_catalog,_manage boolean DEFAULT false) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('key',_c.key,'title',_c.title,'introduction',_c.introduction,'category',_c.category,'engine',_c.engine,'sortOrder',_c.sort_order)
 ||CASE WHEN _manage THEN jsonb_build_object('availability',_c.availability,'enabled',_c.enabled,'visible',_c.visible,'revision',_c.revision) ELSE '{}'::jsonb END
$$;
CREATE FUNCTION public.play_catalog_list(_manage boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 IF _manage THEN PERFORM private.support_require_admin();END IF;
 SELECT COALESCE(jsonb_agg(private.play_catalog_json(c,_manage) ORDER BY c.sort_order,c.key),'[]') INTO items FROM private.play_catalog c WHERE _manage OR(c.enabled AND c.visible AND c.availability='ready');
 RETURN jsonb_build_object('items',items);
END $$;
CREATE FUNCTION public.play_catalog_save(_key text,_title text,_introduction text,_enabled boolean,_visible boolean,_sort_order integer,_expected_revision integer,_reason text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; c private.play_catalog; before_json jsonb; payload jsonb; cached jsonb; result jsonb;
BEGIN
 actor:=private.support_require_admin();
 IF _key IS NULL OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 40 OR _introduction IS NULL OR char_length(btrim(_introduction)) NOT BETWEEN 1 AND 180 OR _enabled IS NULL OR _visible IS NULL OR(_visible AND NOT _enabled) OR _sort_order IS NULL OR _sort_order NOT BETWEEN 0 AND 100 OR _expected_revision IS NULL OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'PLAY_INVALID';END IF;
 payload:=jsonb_build_array(_key,_title,_introduction,_enabled,_visible,_sort_order,_expected_revision,_reason);
 cached:=private.support_cached_request(_request_id,'play_catalog_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO c FROM private.play_catalog WHERE key=_key FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
 IF c.revision<>_expected_revision THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
 IF _enabled AND c.availability<>'ready' THEN RAISE EXCEPTION 'PLAY_UNAVAILABLE';END IF;
 before_json:=private.play_catalog_json(c,true);
 UPDATE private.play_catalog SET title=btrim(_title),introduction=btrim(_introduction),enabled=_enabled,visible=_visible,sort_order=_sort_order,revision=revision+1,updated_at=now() WHERE key=c.key RETURNING * INTO c;
 result:=private.play_catalog_json(c,true);
 INSERT INTO private.play_catalog_audit(actor_id,content_key,reason,before_state,after_state) VALUES(actor,c.key,btrim(_reason),before_json,result);
 RETURN private.support_finish_request(_request_id,'play_catalog_save',payload,result);
END $$;
CREATE FUNCTION private.play_valid_state(_key text,_state jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v jsonb; keys text[]; n numeric; a numeric; w numeric;
BEGIN
 IF _state IS NULL OR jsonb_typeof(_state)<>'object' OR octet_length(_state::text)>5000 THEN RETURN false;END IF;
 SELECT array_agg(key ORDER BY key) INTO keys FROM jsonb_object_keys(_state) key;
 IF _key='2048' THEN
  IF keys IS DISTINCT FROM ARRAY['board','score','status'] OR COALESCE(_state->>'status','') NOT IN ('playing','won','over') OR jsonb_typeof(_state->'score')<>'number' OR (_state->>'score')!~'^[0-9]{1,10}$' OR (_state->>'score')::numeric>2147483647 OR jsonb_typeof(_state->'board')<>'array' OR jsonb_array_length(_state->'board')<>16 THEN RETURN false;END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(_state->'board') LOOP IF jsonb_typeof(v)<>'number' OR v::text !~'^[0-9]{1,7}$' THEN RETURN false;END IF;n:=(v::text)::numeric;IF n<>0 AND n NOT IN(2,4,8,16,32,64,128,256,512,1024,2048,4096,8192,16384,32768,65536,131072,262144,524288,1048576) THEN RETURN false;END IF;END LOOP;
  RETURN true;
 ELSIF _key='tower' THEN
  IF keys IS DISTINCT FROM ARRAY['blocks','status'] OR COALESCE(_state->>'status','') NOT IN ('playing','over') OR jsonb_typeof(_state->'blocks')<>'array' OR jsonb_array_length(_state->'blocks') NOT BETWEEN 1 AND 101 THEN RETURN false;END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(_state->'blocks') LOOP
   IF jsonb_typeof(v)<>'object' OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(v) key) IS DISTINCT FROM ARRAY['left','width'] OR jsonb_typeof(v->'left')<>'number' OR jsonb_typeof(v->'width')<>'number' THEN RETURN false;END IF;
   a:=(v->>'left')::numeric;w:=(v->>'width')::numeric;IF a<0 OR w<0.1 OR w>100 OR a+w>100.01 THEN RETURN false;END IF;
  END LOOP;RETURN true;
 ELSIF _key IN ('relationship','forest-story','night-story','small-luck') THEN
  IF keys IS DISTINCT FROM ARRAY['answers'] OR jsonb_typeof(_state->'answers')<>'array' OR jsonb_array_length(_state->'answers')>3 THEN RETURN false;END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(_state->'answers') LOOP IF v::text NOT IN('0','1','2') THEN RETURN false;END IF;END LOOP;RETURN true;
 END IF;RETURN false;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
CREATE FUNCTION private.play_session_json(_s private.play_sessions) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_s.id,'contentKey',_s.content_key,'state',_s.state,'revision',_s.revision,'createdAt',_s.created_at,'updatedAt',_s.updated_at)
$$;
CREATE FUNCTION public.play_save_session(_id uuid,_key text,_state jsonb,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; c private.play_catalog; s private.play_sessions; payload jsonb; cached jsonb;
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
  INSERT INTO private.play_sessions(owner_id,content_key,state) VALUES(actor,_key,_state) RETURNING * INTO s;
 ELSE
  SELECT * INTO s FROM private.play_sessions WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
  IF s.content_key<>_key OR s.revision<>_expected_revision THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
  UPDATE private.play_sessions SET state=_state,revision=revision+1,updated_at=now() WHERE id=s.id RETURNING * INTO s;
 END IF;
 RETURN private.support_finish_request(_request_id,'play_save_session',payload,private.play_session_json(s));
END $$;
CREATE FUNCTION public.play_my_sessions() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;items jsonb;
BEGIN
 actor:=private.support_require_user();
 SELECT COALESCE(jsonb_agg(private.play_session_json(s) ORDER BY s.updated_at DESC,s.id),'[]') INTO items FROM private.play_sessions s WHERE owner_id=actor AND deleted_at IS NULL;
 RETURN jsonb_build_object('items',items);
END $$;
CREATE FUNCTION public.play_get_session(_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;s private.play_sessions;
BEGIN
 actor:=private.support_require_user();SELECT * INTO s FROM private.play_sessions WHERE id=_id AND owner_id=actor AND deleted_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;RETURN private.play_session_json(s);
END $$;
CREATE FUNCTION public.play_delete_session(_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;s private.play_sessions;payload jsonb;cached jsonb;
BEGIN
 actor:=private.support_require_user();payload:=jsonb_build_array(_id,_expected_revision);cached:=private.support_cached_request(_request_id,'play_delete_session',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO s FROM private.play_sessions WHERE id=_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLAY_NOT_FOUND';END IF;
 IF _expected_revision IS NULL OR s.revision<>_expected_revision THEN RAISE EXCEPTION 'PLAY_CONFLICT';END IF;
 UPDATE private.play_sessions SET deleted_at=now(),state='{}',revision=revision+1,updated_at=now() WHERE id=s.id;
 -- Wipe retry payloads containing this play state. Keep their request tombstones;
 -- a retry of the deleted save must not return or resurrect the old personal data.
 UPDATE private.support_requests SET payload=jsonb_build_object('deletedPlaySession',s.id),response=jsonb_build_object('deleted',true)
 WHERE actor_id=actor AND operation='play_save_session' AND response->>'id'=s.id::text;
 RETURN private.support_finish_request(_request_id,'play_delete_session',payload,jsonb_build_object('deleted',true));
END $$;
REVOKE ALL ON FUNCTION private.play_catalog_json(private.play_catalog,boolean),private.play_valid_state(text,jsonb),private.play_session_json(private.play_sessions) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.play_catalog_list(boolean),public.play_catalog_save(text,text,text,boolean,boolean,integer,integer,text,uuid),public.play_save_session(uuid,text,jsonb,integer,uuid),public.play_my_sessions(),public.play_get_session(uuid),public.play_delete_session(uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.play_catalog_list(boolean) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.play_catalog_save(text,text,text,boolean,boolean,integer,integer,text,uuid),public.play_save_session(uuid,text,jsonb,integer,uuid),public.play_my_sessions(),public.play_get_session(uuid),public.play_delete_session(uuid,integer,uuid) TO authenticated;
COMMIT;
