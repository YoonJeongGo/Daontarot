-- 128: Pinned Storage v1.81.0 compatibility, without an application service key.
-- Actual dist/internal/database/{pg-connection,tenant,postgres/scope}.js:
-- final commit replaces caller claims with internal {role:'service_role'};
-- session_user remains supabase_storage_admin and Storage retains object owner_id.
-- Caller permission probes and all app RPCs still require their real caller JWT.
BEGIN;
CREATE FUNCTION private.media_storage_internal_commit() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='supabase_storage_admin'
 AND current_setting('role',true)='service_role'
 AND current_setting('request.jwt.claim.role',true)='service_role'
 AND auth.uid() IS NULL
 AND current_setting('request.method',true)='POST'
 AND storage.allow_only_operation('object.upload')
$$;
-- Only internal triggers may use this helper. Public issue/confirm continue to
-- use media_owned_target(), which also requires owner=auth.uid().
CREATE FUNCTION private.media_storage_target_matches(_owner uuid,_purpose text,_path text,_post uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token_pattern text:='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
BEGIN
 IF _owner IS NULL OR _path IS NULL THEN RETURN false;END IF;
 IF _purpose='avatar' THEN
  RETURN _post IS NULL AND _path ~ ('^'||_owner::text||'/avatar-'||token_pattern||'-'||token_pattern||'\.(png|jpg|webp)$');
 ELSIF _purpose='news' THEN
  RETURN _post IS NOT NULL AND _path ~ ('^'||_owner::text||'/'||_post::text||'/image-'||token_pattern||'-'||token_pattern||'\.(png|jpg|webp)$')
   AND EXISTS(SELECT 1 FROM private.counselor_news n JOIN public.tarotists t ON t.id=n.counselor_id
    WHERE n.id=_post AND n.author_id=_owner AND n.deleted_at IS NULL AND NOT n.hidden AND t.is_active
    AND private.owns_tarotist(n.counselor_id,_owner));
 END IF;
 RETURN false;
END $$;
CREATE OR REPLACE FUNCTION private.media_guard_storage_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g private.media_upload_grants;internal_commit boolean;
BEGIN
 IF NEW.bucket_id NOT IN('avatars','news-media') THEN RETURN NEW;END IF;
 SELECT * INTO g FROM private.media_upload_grants WHERE bucket_id=NEW.bucket_id AND object_path=NEW.name FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MEDIA_UPLOAD_GRANT_REQUIRED' USING ERRCODE='42501';END IF;
 internal_commit:=COALESCE(private.media_storage_internal_commit(),false);
 IF internal_commit THEN
  IF NEW.owner_id IS DISTINCT FROM g.owner_id::text OR NOT private.media_storage_target_matches(g.owner_id,g.purpose,g.object_path,g.post_id)
   THEN RAISE EXCEPTION 'MEDIA_INTERNAL_OWNER_MISMATCH' USING ERRCODE='42501';END IF;
 ELSE
  IF g.owner_id IS DISTINCT FROM auth.uid() OR NOT private.media_owned_target(g.owner_id,g.purpose,g.object_path,g.post_id)
   THEN RAISE EXCEPTION 'MEDIA_CALLER_REQUIRED' USING ERRCODE='42501';END IF;
 END IF;
 IF g.consumed_at IS NOT NULL OR g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MEDIA_UPLOAD_GRANT_EXPIRED_OR_USED' USING ERRCODE='42501';END IF;
 -- Internal final writes MUST have full measured size; caller probes must have
 -- the declared size. No null/missing-metadata exception is introduced.
 IF NOT private.media_metadata_matches(NEW.metadata,g.byte_size,g.mime_type,internal_commit) THEN RAISE EXCEPTION 'MEDIA_UPLOAD_METADATA_MISMATCH' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.media_attestation_keys WHERE singleton AND enabled) THEN RAISE EXCEPTION 'MEDIA_UPLOAD_DISABLED' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION private.media_consume_storage_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.bucket_id IN('avatars','news-media') THEN
  UPDATE private.media_upload_grants SET consumed_at=clock_timestamp()
   WHERE bucket_id=NEW.bucket_id AND object_path=NEW.name AND consumed_at IS NULL
    AND (owner_id=auth.uid() OR (private.media_storage_internal_commit() AND owner_id::text=NEW.owner_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'MEDIA_GRANT_REUSED' USING ERRCODE='42501';END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.media_storage_internal_commit(),private.media_storage_target_matches(uuid,text,text,uuid),private.media_guard_storage_insert(),private.media_consume_storage_insert() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
