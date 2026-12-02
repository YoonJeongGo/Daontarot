-- Processed image attachments follow the exact current news draft/publication.
-- No public bucket and no originals. Storage URL signing is denied below.
BEGIN;
ALTER TABLE private.counselor_news ADD COLUMN draft_media_ids uuid[] NOT NULL DEFAULT '{}', ADD COLUMN published_media_ids uuid[] NOT NULL DEFAULT '{}';
CREATE TABLE private.news_media (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid NOT NULL REFERENCES private.counselor_news(id),
 owner_id uuid NOT NULL REFERENCES auth.users(id),object_path text NOT NULL UNIQUE,
 mime_type text NOT NULL CHECK(mime_type IN('image/png','image/jpeg','image/webp')),byte_size integer NOT NULL CHECK(byte_size BETWEEN 1 AND 5242880),
 sha256 text NOT NULL CHECK(sha256~'^[0-9a-f]{64}$'),source_sha256 text NOT NULL CHECK(source_sha256~'^[0-9a-f]{64}$'),
 request_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(owner_id,request_id)
);
ALTER TABLE private.news_media ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.news_media FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.news_media_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 NEW.published_media_ids:=CASE WHEN NEW.deleted_at IS NULL AND NEW.published_at IS NOT NULL THEN NEW.draft_media_ids ELSE '{}'::uuid[] END;
 RETURN NEW;
END $$;
CREATE TRIGGER news_media_publication_snapshot BEFORE UPDATE OF published_title,published_body,published_at,deleted_at ON private.counselor_news FOR EACH ROW EXECUTE FUNCTION private.news_media_snapshot();
REVOKE ALL ON FUNCTION private.news_media_snapshot() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.news_media_upload_check(_post_id uuid,_expected_revision integer,_request_id uuid,_source_sha256 text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();n private.counselor_news;m private.news_media;
BEGIN
 IF _request_id IS NULL OR _source_sha256 IS NULL OR _source_sha256!~'^[0-9a-f]{64}$' OR _expected_revision IS NULL THEN RAISE EXCEPTION 'NEWS_MEDIA_INVALID';END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id AND deleted_at IS NULL;
 IF NOT FOUND OR NOT private.owns_tarotist(n.counselor_id,actor) THEN RAISE EXCEPTION 'NEWS_MEDIA_FORBIDDEN';END IF;
 SELECT * INTO m FROM private.news_media WHERE owner_id=actor AND request_id=_request_id;
 IF FOUND THEN
  IF m.post_id<>n.id OR m.source_sha256<>_source_sha256 OR NOT(m.id=ANY(n.draft_media_ids)) THEN RAISE EXCEPTION 'NEWS_MEDIA_CONFLICT';END IF;
  RETURN jsonb_build_object('id',m.id,'revision',n.revision);
 END IF;
 IF n.revision<>_expected_revision THEN RAISE EXCEPTION 'NEWS_MEDIA_CONFLICT';END IF;
 IF cardinality(n.draft_media_ids)>=3 THEN RAISE EXCEPTION 'NEWS_MEDIA_LIMIT';END IF;
 RETURN jsonb_build_object('id',null,'revision',n.revision);
END $$;
CREATE FUNCTION public.news_media_register(_post_id uuid,_expected_revision integer,_request_id uuid,_source_sha256 text,_path text,_mime text,_size integer,_sha256 text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();n private.counselor_news;m private.news_media;cached jsonb;
BEGIN
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id FOR UPDATE;
 cached:=public.news_media_upload_check(_post_id,_expected_revision,_request_id,_source_sha256);
 IF cached->>'id' IS NOT NULL THEN RETURN cached;END IF;
 IF _mime IS NULL OR _mime NOT IN('image/png','image/jpeg','image/webp') OR _size IS NULL OR _size NOT BETWEEN 1 AND 5242880 OR _sha256 IS NULL OR _sha256!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'NEWS_MEDIA_INVALID';END IF;
 IF NOT private.media_upload_verified(actor,'news',_path,n.id) OR NOT EXISTS(SELECT 1 FROM private.media_upload_grants WHERE owner_id=actor AND purpose='news' AND object_path=_path AND post_id=n.id AND sha256=_sha256 AND byte_size=_size AND mime_type=_mime) THEN RAISE EXCEPTION 'NEWS_MEDIA_UNVERIFIED';END IF;
 INSERT INTO private.news_media(post_id,owner_id,object_path,mime_type,byte_size,sha256,source_sha256,request_id) VALUES(n.id,actor,_path,_mime,_size,_sha256,_source_sha256,_request_id) RETURNING * INTO m;
 UPDATE private.counselor_news SET draft_media_ids=array_append(draft_media_ids,m.id),revision=revision+1,updated_at=now() WHERE id=n.id RETURNING * INTO n;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,n.id,m.id,'media_attach');
 RETURN jsonb_build_object('id',m.id,'revision',n.revision);
END $$;
CREATE FUNCTION public.news_media_remove(_post_id uuid,_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();n private.counselor_news;payload jsonb;cached jsonb;
BEGIN
 payload:=jsonb_build_array(_post_id,_id,_expected_revision);cached:=private.support_cached_request(_request_id,'news_media_remove',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT private.owns_tarotist(n.counselor_id,actor) THEN RAISE EXCEPTION 'NEWS_MEDIA_FORBIDDEN';END IF;
 IF _expected_revision IS NULL OR n.revision<>_expected_revision OR NOT COALESCE(_id=ANY(n.draft_media_ids),false) THEN RAISE EXCEPTION 'NEWS_MEDIA_CONFLICT';END IF;
 UPDATE private.counselor_news SET draft_media_ids=array_remove(draft_media_ids,_id),revision=revision+1,updated_at=now() WHERE id=n.id RETURNING * INTO n;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,n.id,_id,'media_remove_draft');
 RETURN private.support_finish_request(_request_id,'news_media_remove',payload,jsonb_build_object('id',_id,'revision',n.revision));
END $$;
CREATE FUNCTION public.news_media_list(_post_id uuid,_manage boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE n private.counselor_news;items jsonb;
BEGIN
 IF _manage IS NULL OR NOT COALESCE((CASE WHEN _manage THEN private.news_manage(_post_id) ELSE private.news_visible(_post_id) END),false) THEN RAISE EXCEPTION 'NEWS_MEDIA_NOT_FOUND';END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.id,'mime',m.mime_type,'bytes',m.byte_size) ORDER BY a.ordinality),'[]') INTO items FROM unnest(CASE WHEN _manage THEN n.draft_media_ids ELSE n.published_media_ids END) WITH ORDINALITY a(id,ordinality) JOIN private.news_media m ON m.id=a.id AND m.post_id=n.id;
 RETURN jsonb_build_object('items',items,'revision',n.revision);
END $$;
CREATE FUNCTION public.news_media_resolve(_post_id uuid,_id uuid,_manage boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE n private.counselor_news;m private.news_media;
BEGIN
 IF _manage IS NULL OR NOT COALESCE((CASE WHEN _manage THEN private.news_manage(_post_id) ELSE private.news_visible(_post_id) END),false) THEN RAISE EXCEPTION 'NEWS_MEDIA_NOT_FOUND';END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id;
 IF NOT COALESCE(_id=ANY(CASE WHEN _manage THEN n.draft_media_ids ELSE n.published_media_ids END),false) THEN RAISE EXCEPTION 'NEWS_MEDIA_NOT_FOUND';END IF;
 SELECT * INTO m FROM private.news_media WHERE id=_id AND post_id=n.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NEWS_MEDIA_NOT_FOUND';END IF;
 RETURN jsonb_build_object('path',m.object_path,'mime',m.mime_type,'bytes',m.byte_size,'sha256',m.sha256);
END $$;
CREATE FUNCTION public.news_media_storage_read(_path text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.news_media m JOIN private.counselor_news n ON n.id=m.post_id WHERE m.object_path=_path AND n.deleted_at IS NULL AND
 ((private.news_manage(n.id) AND (m.id=ANY(n.draft_media_ids) OR m.id=ANY(n.published_media_ids))) OR (private.news_visible(n.id) AND m.id=ANY(n.published_media_ids))))
 OR EXISTS(SELECT 1 FROM private.media_upload_grants g JOIN private.counselor_news n ON n.id=g.post_id WHERE g.object_path=_path AND g.purpose='news' AND g.owner_id=auth.uid() AND g.consumed_at IS NOT NULL AND g.verified_at IS NULL AND g.expires_at>now() AND n.deleted_at IS NULL AND private.owns_tarotist(n.counselor_id,auth.uid()))
$$;
CREATE FUNCTION public.news_media_storage_cleanup(_path text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM private.media_upload_grants WHERE owner_id=auth.uid() AND purpose='news' AND object_path=_path)
 AND NOT EXISTS(SELECT 1 FROM private.news_media WHERE object_path=_path)
$$;
CREATE FUNCTION public.news_media_reorder(_post_id uuid,_ids uuid[],_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();n private.counselor_news;payload jsonb;cached jsonb;
BEGIN
 IF _ids IS NULL OR _expected_revision IS NULL OR cardinality(_ids)>3 OR array_position(_ids,NULL) IS NOT NULL THEN RAISE EXCEPTION 'NEWS_MEDIA_INVALID';END IF;
 payload:=jsonb_build_array(_post_id,_ids,_expected_revision);cached:=private.support_cached_request(_request_id,'news_media_reorder',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
 SELECT * INTO n FROM private.counselor_news WHERE id=_post_id AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT COALESCE(private.owns_tarotist(n.counselor_id,actor),false) THEN RAISE EXCEPTION 'NEWS_MEDIA_FORBIDDEN';END IF;
 IF n.revision<>_expected_revision THEN RAISE EXCEPTION 'NEWS_MEDIA_CONFLICT';END IF;
 IF ARRAY(SELECT x FROM unnest(_ids)x ORDER BY x) IS DISTINCT FROM ARRAY(SELECT x FROM unnest(n.draft_media_ids)x ORDER BY x) THEN RAISE EXCEPTION 'NEWS_MEDIA_INVALID';END IF;
 UPDATE private.counselor_news SET draft_media_ids=_ids,revision=revision+1,updated_at=now() WHERE id=n.id RETURNING * INTO n;
 INSERT INTO private.news_audit(actor_id,post_id,target_id,action) VALUES(actor,n.id,n.id,'media_reorder');
 RETURN private.support_finish_request(_request_id,'news_media_reorder',payload,jsonb_build_object('revision',n.revision));
END $$;
DO $$DECLARE r record;BEGIN
 FOR r IN SELECT p.oid::regprocedure AS fn,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'news_media_%' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',r.fn);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated',r.fn);
 IF r.proname IN('news_media_list','news_media_resolve','news_media_storage_read','news_media_storage_cleanup') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon',r.fn);END IF;
 END LOOP;
END $$;
CREATE POLICY "News current attachments read" ON storage.objects FOR SELECT TO anon,authenticated USING(bucket_id='news-media' AND public.news_media_storage_read(name));
DO $$BEGIN IF to_regprocedure('storage.allow_any_operation(text[])') IS NULL OR to_regprocedure('storage.allow_only_operation(text)') IS NULL THEN RAISE EXCEPTION 'NEWS_MEDIA_STORAGE_OPERATION_HELPERS_REQUIRED';END IF;END $$;
-- Official Storage operation allowlist: authenticated byte download, or cleanup
-- of this caller's unattached upload only. Signing/list/copy/move are not allowed.
CREATE POLICY "News attachment current visibility required" ON storage.objects AS RESTRICTIVE FOR SELECT TO anon,authenticated USING(bucket_id<>'news-media' OR
 (storage.allow_only_operation('object.get_authenticated') AND public.news_media_storage_read(name)) OR
 (storage.allow_any_operation(ARRAY['object.delete','object.delete_many']) AND public.news_media_storage_cleanup(name)));
CREATE POLICY "News attached artifacts cannot be directly deleted" ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated USING(bucket_id<>'news-media' OR public.news_media_storage_cleanup(name));
COMMIT;
