-- 129: Stable request identity for image-upload response loss and duplicate sends.
-- Upload/byte confirmation still use 126/128; linking + response ledger is atomic.
BEGIN;
CREATE FUNCTION private.avatar_cached_response(_cached jsonb,_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF _cached IS NULL THEN RETURN NULL;END IF;
 IF _actor IS DISTINCT FROM auth.uid() OR _cached->>'path' IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.profiles WHERE user_id=_actor AND avatar_url=_cached->>'path')
  OR NOT private.media_upload_verified(_actor,'avatar',_cached->>'path',NULL)
 THEN RAISE EXCEPTION 'AVATAR_REQUEST_CONFLICT';END IF;
 RETURN _cached;
END $$;
CREATE FUNCTION public.avatar_upload_request(_request_id uuid,_source_sha256 text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();cached jsonb;
BEGIN
 IF _source_sha256 IS NULL OR _source_sha256!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'AVATAR_REQUEST_INVALID';END IF;
 cached:=private.support_cached_request(_request_id,'avatar_upload',jsonb_build_array(_source_sha256));
 RETURN private.avatar_cached_response(cached,actor);
END $$;
CREATE FUNCTION public.avatar_upload_commit(_request_id uuid,_source_sha256 text,_path text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();cached jsonb;payload jsonb;linked text;
BEGIN
 IF _source_sha256 IS NULL OR _source_sha256!~'^[0-9a-f]{64}$' OR _path IS NULL THEN RAISE EXCEPTION 'AVATAR_REQUEST_INVALID';END IF;
 payload:=jsonb_build_array(_source_sha256);
 cached:=private.support_cached_request(_request_id,'avatar_upload',payload);
 IF cached IS NOT NULL THEN RETURN private.avatar_cached_response(cached,actor);END IF;
 IF NOT private.media_upload_verified(actor,'avatar',_path,NULL) THEN RAISE EXCEPTION 'MEDIA_AVATAR_UNVERIFIED' USING ERRCODE='42501';END IF;
 UPDATE public.profiles SET avatar_url=_path WHERE user_id=actor RETURNING avatar_url INTO linked;
 IF NOT FOUND OR linked IS DISTINCT FROM _path THEN RAISE EXCEPTION 'AVATAR_PROFILE_REQUIRED';END IF;
 RETURN private.support_finish_request(_request_id,'avatar_upload',payload,jsonb_build_object('ok',true,'path',linked));
END $$;
REVOKE ALL ON FUNCTION private.avatar_cached_response(jsonb,uuid),public.avatar_upload_request(uuid,text),public.avatar_upload_commit(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.avatar_upload_request(uuid,text),public.avatar_upload_commit(uuid,text,text) TO authenticated;
COMMIT;
