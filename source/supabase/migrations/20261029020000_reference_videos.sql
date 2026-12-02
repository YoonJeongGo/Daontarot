-- Local video publication and owner-only resume records. No external provider.
-- Requires support user/admin/request helpers. Existing migrations are immutable.
BEGIN;
CREATE TABLE private.video_assets (
 key text PRIMARY KEY, media_path text NOT NULL UNIQUE,
 duration_ms integer NOT NULL CHECK(duration_ms BETWEEN 1 AND 300000),
 is_test boolean NOT NULL DEFAULT true,
 CHECK(key='daon-synthetic-video-v1'),
 CHECK(media_path='/test-media/daon-synthetic-video.webm')
);
INSERT INTO private.video_assets(key,media_path,duration_ms,is_test)
 VALUES('daon-synthetic-video-v1','/test-media/daon-synthetic-video.webm',11817,true);
CREATE TABLE private.video_catalog (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 80),
 introduction text NOT NULL CHECK(char_length(introduction) BETWEEN 1 AND 1000),
 asset_key text NOT NULL REFERENCES private.video_assets(key),
 rights_confirmed boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1,
 published_snapshot jsonb, published_revision integer NOT NULL DEFAULT 0,
 publication_revision integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.video_progress (
 owner_id uuid NOT NULL REFERENCES auth.users(id),video_id uuid NOT NULL REFERENCES private.video_catalog(id),
 position_ms integer NOT NULL DEFAULT 0 CHECK(position_ms>=0),
 content_revision integer NOT NULL,revision integer NOT NULL DEFAULT 1,
 deleted boolean NOT NULL DEFAULT false,updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,video_id)
);
CREATE INDEX ON private.video_progress(owner_id,updated_at DESC,video_id);
CREATE TABLE private.video_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES auth.users(id),video_id uuid NOT NULL REFERENCES private.video_catalog(id),
 action text NOT NULL CHECK(action IN('create','edit','publish','unpublish')),
 reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 revision integer NOT NULL,publication_revision integer NOT NULL
);
ALTER TABLE private.video_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.video_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.video_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.video_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.video_assets,private.video_catalog,private.video_progress,private.video_audit FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.video_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.video_json(_v private.video_catalog,_manage boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN _manage THEN
  jsonb_build_object('id',_v.id,'title',_v.title,'introduction',_v.introduction,'assetKey',_v.asset_key,
   'durationMs',a.duration_ms,'isTest',a.is_test,'rightsConfirmed',_v.rights_confirmed,
   'revision',_v.revision,'published',_v.published_snapshot IS NOT NULL,
   'publishedRevision',_v.published_revision,'publicationRevision',_v.publication_revision)
 ELSE _v.published_snapshot||jsonb_build_object('id',_v.id,'publishedRevision',_v.published_revision) END
 FROM private.video_assets a WHERE a.key=_v.asset_key
$$;
CREATE FUNCTION private.video_progress_json(_p private.video_progress) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('videoId',_p.video_id,'positionMs',_p.position_ms,
  'contentRevision',_p.content_revision,'revision',_p.revision,'deleted',_p.deleted,'updatedAt',_p.updated_at)
$$;
CREATE FUNCTION public.video_list(_manage boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 IF _manage IS NULL THEN RAISE EXCEPTION 'VIDEO_INVALID';END IF;
 IF _manage THEN PERFORM private.support_require_admin();END IF;
 SELECT COALESCE(jsonb_agg(private.video_json(v,_manage) ORDER BY v.created_at DESC,v.id),'[]') INTO items
 FROM private.video_catalog v WHERE _manage OR v.published_snapshot IS NOT NULL;
 RETURN jsonb_build_object('items',items);
END $$;
CREATE FUNCTION public.video_get(_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v private.video_catalog;
BEGIN
 SELECT * INTO v FROM private.video_catalog WHERE id=_id AND published_snapshot IS NOT NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
 RETURN private.video_json(v,false);
END $$;
CREATE FUNCTION public.video_save(_id uuid,_title text,_introduction text,_asset_key text,_rights_confirmed boolean,
 _expected_revision integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;payload jsonb;cached jsonb;result jsonb;verb text;
BEGIN
 actor:=private.support_require_admin();
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 80 OR _introduction IS NULL OR char_length(btrim(_introduction)) NOT BETWEEN 1 AND 1000
  OR _asset_key IS NULL OR NOT EXISTS(SELECT 1 FROM private.video_assets WHERE key=_asset_key)
  OR _rights_confirmed IS NULL OR _expected_revision IS NULL OR _expected_revision<0
  OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'VIDEO_INVALID';END IF;
 payload:=jsonb_build_array(_id,_title,_introduction,_asset_key,_rights_confirmed,_expected_revision,_reason);
 cached:=private.support_cached_request(_request_id,'video_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 IF _id IS NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:video:catalog',0));
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
  IF (SELECT count(*) FROM private.video_catalog)>=200 THEN RAISE EXCEPTION 'VIDEO_LIMIT';END IF;
  INSERT INTO private.video_catalog(title,introduction,asset_key,rights_confirmed)
   VALUES(btrim(_title),btrim(_introduction),_asset_key,_rights_confirmed) RETURNING * INTO v;verb:='create';
 ELSE
  SELECT * INTO v FROM private.video_catalog WHERE id=_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
  IF v.revision<>_expected_revision THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
  UPDATE private.video_catalog SET title=btrim(_title),introduction=btrim(_introduction),asset_key=_asset_key,
   rights_confirmed=_rights_confirmed,revision=revision+1,updated_at=now() WHERE id=_id RETURNING * INTO v;verb:='edit';
 END IF;
 INSERT INTO private.video_audit(actor_id,video_id,action,reason,revision,publication_revision)
  VALUES(actor,v.id,verb,btrim(_reason),v.revision,v.publication_revision);
 result:=private.video_json(v,true);
 RETURN private.support_finish_request(_request_id,'video_save',payload,result);
END $$;
CREATE FUNCTION public.video_publish(_id uuid,_publish boolean,_expected_revision integer,
 _expected_publication_revision integer,_reason text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;a private.video_assets;payload jsonb;cached jsonb;result jsonb;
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
 SELECT * INTO a FROM private.video_assets WHERE key=v.asset_key;
 UPDATE private.video_catalog SET published_snapshot=CASE WHEN _publish THEN
  jsonb_build_object('title',v.title,'introduction',v.introduction,'mediaPath',a.media_path,'durationMs',a.duration_ms,'isTest',a.is_test)
  ELSE NULL END,published_revision=CASE WHEN _publish THEN v.revision ELSE published_revision END,
  publication_revision=publication_revision+1,updated_at=now() WHERE id=_id RETURNING * INTO v;
 INSERT INTO private.video_audit(actor_id,video_id,action,reason,revision,publication_revision)
  VALUES(actor,v.id,CASE WHEN _publish THEN 'publish' ELSE 'unpublish' END,btrim(_reason),v.revision,v.publication_revision);
 result:=private.video_json(v,true);
 RETURN private.support_finish_request(_request_id,'video_publish',payload,result);
END $$;
CREATE FUNCTION public.video_progress_get(_video_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;p private.video_progress;
BEGIN
 actor:=private.support_require_user();
 SELECT * INTO v FROM private.video_catalog WHERE id=_video_id AND published_snapshot IS NOT NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
 SELECT * INTO p FROM private.video_progress WHERE owner_id=actor AND video_id=_video_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('videoId',_video_id,'positionMs',0,'contentRevision',v.published_revision,'revision',0,'deleted',false,'updatedAt',NULL);END IF;
 RETURN private.video_progress_json(p)||jsonb_build_object('positionMs',CASE WHEN p.deleted OR p.content_revision<>v.published_revision THEN 0 ELSE p.position_ms END);
END $$;
CREATE FUNCTION public.video_progress_save(_video_id uuid,_position_ms integer,_content_revision integer,
 _expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;v private.video_catalog;p private.video_progress;payload jsonb;cached jsonb;result jsonb;
BEGIN
 actor:=private.support_require_user();
 SELECT * INTO v FROM private.video_catalog WHERE id=_video_id AND published_snapshot IS NOT NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
 IF _position_ms IS NULL OR _position_ms<0 OR _position_ms>(v.published_snapshot->>'durationMs')::integer
  OR _content_revision IS NULL OR _content_revision<>v.published_revision OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'VIDEO_INVALID';END IF;
 payload:=jsonb_build_array(_video_id,_position_ms,_content_revision,_expected_revision);
 cached:=private.support_cached_request(_request_id,'video_progress_save',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:video:progress:'||actor::text||':'||_video_id::text,0));
 SELECT * INTO p FROM private.video_progress WHERE owner_id=actor AND video_id=_video_id FOR UPDATE;
 IF NOT FOUND THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
  INSERT INTO private.video_progress(owner_id,video_id,position_ms,content_revision)
   VALUES(actor,_video_id,_position_ms,_content_revision) RETURNING * INTO p;
 ELSE
  IF p.revision<>_expected_revision THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
  UPDATE private.video_progress SET position_ms=_position_ms,content_revision=_content_revision,
   revision=revision+1,deleted=false,updated_at=now() WHERE owner_id=actor AND video_id=_video_id RETURNING * INTO p;
 END IF;
 result:=private.video_progress_json(p);
 RETURN private.support_finish_request(_request_id,'video_progress_save',payload,result);
END $$;
CREATE FUNCTION public.video_my_history() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;items jsonb;
BEGIN
 actor:=private.support_require_user();
 SELECT COALESCE(jsonb_agg(private.video_progress_json(p)||jsonb_build_object('video',CASE WHEN v.published_snapshot IS NOT NULL THEN private.video_json(v,false) ELSE NULL END)
  ORDER BY p.updated_at DESC,p.video_id),'[]') INTO items
 FROM private.video_progress p JOIN private.video_catalog v ON v.id=p.video_id WHERE p.owner_id=actor AND NOT p.deleted;
 RETURN jsonb_build_object('items',items);
END $$;
CREATE FUNCTION public.video_progress_delete(_video_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid;p private.video_progress;payload jsonb;cached jsonb;
BEGIN
 actor:=private.support_require_user();payload:=jsonb_build_array(_video_id,_expected_revision);
 cached:=private.support_cached_request(_request_id,'video_progress_delete',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:video:progress:'||actor::text||':'||_video_id::text,0));
 SELECT * INTO p FROM private.video_progress WHERE owner_id=actor AND video_id=_video_id AND NOT deleted FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'VIDEO_NOT_FOUND';END IF;
 IF _expected_revision IS NULL OR p.revision<>_expected_revision THEN RAISE EXCEPTION 'VIDEO_CONFLICT';END IF;
 UPDATE private.video_progress SET position_ms=0,deleted=true,revision=revision+1,updated_at=now()
  WHERE owner_id=actor AND video_id=_video_id;
 UPDATE private.support_requests SET payload=jsonb_build_object('deletedVideo',_video_id),response=jsonb_build_object('deleted',true)
  WHERE actor_id=actor AND operation='video_progress_save' AND response->>'videoId'=_video_id::text;
 RETURN private.support_finish_request(_request_id,'video_progress_delete',payload,jsonb_build_object('deleted',true));
END $$;
CREATE FUNCTION public.video_audit_list(_video_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb;
BEGIN
 PERFORM private.support_require_admin();
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',x.id,'action',x.action,'reason',x.reason,'createdAt',x.created_at,'revision',x.revision,'publicationRevision',x.publication_revision) ORDER BY x.id DESC),'[]') INTO items
 FROM (SELECT * FROM private.video_audit WHERE video_id=_video_id ORDER BY id DESC LIMIT 100) x;
 RETURN jsonb_build_object('items',items);
END $$;
REVOKE ALL ON FUNCTION private.video_json(private.video_catalog,boolean),private.video_progress_json(private.video_progress) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.video_list(boolean),public.video_get(uuid),public.video_save(uuid,text,text,text,boolean,integer,text,uuid),
 public.video_publish(uuid,boolean,integer,integer,text,uuid),public.video_progress_get(uuid),public.video_progress_save(uuid,integer,integer,integer,uuid),
 public.video_my_history(),public.video_progress_delete(uuid,integer,uuid),public.video_audit_list(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.video_list(boolean),public.video_get(uuid) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.video_save(uuid,text,text,text,boolean,integer,text,uuid),public.video_publish(uuid,boolean,integer,integer,text,uuid),
 public.video_progress_get(uuid),public.video_progress_save(uuid,integer,integer,integer,uuid),public.video_my_history(),
 public.video_progress_delete(uuid,integer,uuid),public.video_audit_list(uuid) TO authenticated;
COMMIT;
