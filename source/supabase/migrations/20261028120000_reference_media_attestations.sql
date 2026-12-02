-- 126: User-approved, isolated-local media attestation. No key is installed here.
-- Use caller JWTs and Storage HTTP for objects. Never grant general object writes.
-- This custom Storage trigger integration must be verified against the pinned
-- Storage API version (v1.81.0); upstream schema upgrades need renewed testing.
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_extension WHERE extname='pgcrypto') THEN
  RAISE EXCEPTION 'MEDIA_PGCRYPTO_REQUIRED';
 END IF;
END $$;

CREATE TABLE private.media_attestation_keys (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 secret_hex text NOT NULL CHECK(secret_hex ~ '^[0-9a-f]{64}$'),
 enabled boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.media_upload_grants (
 bucket_id text NOT NULL CHECK(bucket_id IN('avatars','news-media')),
 object_path text NOT NULL,owner_id uuid NOT NULL REFERENCES auth.users(id),
 purpose text NOT NULL CHECK(purpose IN('avatar','news')),
 post_id uuid REFERENCES private.counselor_news(id),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 5242880),
 mime_type text NOT NULL CHECK(mime_type IN('image/png','image/jpeg','image/webp')),
 expires_epoch bigint NOT NULL,expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),consumed_at timestamptz,verified_at timestamptz,
 PRIMARY KEY(bucket_id,object_path),
 CHECK((purpose='avatar' AND bucket_id='avatars' AND post_id IS NULL) OR
       (purpose='news' AND bucket_id='news-media' AND post_id IS NOT NULL)),
 CHECK(verified_at IS NULL OR consumed_at IS NOT NULL)
);
ALTER TABLE private.media_attestation_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.media_upload_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.media_attestation_keys,private.media_upload_grants FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.media_signature_valid(_message text,_signature text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE key_hex text;crypto_schema text;expected bytea;provided bytea;difference integer:=0;i integer;
BEGIN
 IF _signature IS NULL OR _signature!~'^[0-9a-f]{64}$' OR _message IS NULL THEN RETURN false;END IF;
 SELECT secret_hex INTO key_hex FROM private.media_attestation_keys WHERE singleton AND enabled;
 IF key_hex IS NULL THEN RETURN false;END IF;
 SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pgcrypto';
 IF crypto_schema IS NULL THEN RETURN false;END IF;
 -- Identifier comes only from the installed extension; all data are bound args.
 EXECUTE format('SELECT %I.hmac(convert_to($1,''UTF8''),decode($2,''hex''),''sha256'')',crypto_schema)
 INTO expected USING _message,key_hex;
 provided:=decode(_signature,'hex');
 FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected,i) # get_byte(provided,i));END LOOP;
 RETURN difference=0;
END $$;

CREATE FUNCTION private.media_owned_target(_owner uuid,_purpose text,_path text,_post uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token_pattern text:='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
BEGIN
 IF _owner IS NULL OR _owner IS DISTINCT FROM auth.uid() OR _path IS NULL THEN RETURN false;END IF;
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

CREATE FUNCTION public.issue_media_upload(p_purpose text,p_object_path text,p_sha256 text,p_bytes bigint,p_expires_at bigint,p_signature text,p_post_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=auth.uid();bucket text;mime text;canonical text;g private.media_upload_grants;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501';END IF;
 IF NOT private.media_owned_target(actor,p_purpose,p_object_path,p_post_id) THEN RAISE EXCEPTION 'MEDIA_TARGET_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF p_sha256 IS NULL OR p_sha256!~'^[0-9a-f]{64}$' OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 5242880 OR p_expires_at IS NULL
  OR p_expires_at<=extract(epoch FROM clock_timestamp()) OR p_expires_at>extract(epoch FROM clock_timestamp())+300 THEN RAISE EXCEPTION 'MEDIA_ATTESTATION_INVALID';END IF;
 bucket:=CASE p_purpose WHEN 'avatar' THEN 'avatars' ELSE 'news-media' END;
 mime:=CASE right(p_object_path,4) WHEN '.png' THEN 'image/png' WHEN '.jpg' THEN 'image/jpeg' ELSE 'image/webp' END;
 canonical:=array_to_string(ARRAY['v1',actor::text,p_purpose,bucket,p_object_path,COALESCE(p_post_id::text,''),p_sha256,p_bytes::text,p_expires_at::text],E'\n');
 IF NOT private.media_signature_valid(canonical,p_signature) THEN RAISE EXCEPTION 'MEDIA_ATTESTATION_INVALID' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:media:'||bucket||':'||p_object_path,0));
 SELECT * INTO g FROM private.media_upload_grants WHERE bucket_id=bucket AND object_path=p_object_path FOR UPDATE;
 IF FOUND THEN
  IF g.owner_id<>actor OR g.purpose<>p_purpose OR g.post_id IS DISTINCT FROM p_post_id OR g.sha256<>p_sha256 OR g.byte_size<>p_bytes OR g.expires_epoch<>p_expires_at OR g.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'MEDIA_GRANT_REUSED';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id=bucket AND name=p_object_path) THEN RAISE EXCEPTION 'MEDIA_OBJECT_EXISTS';END IF;
  INSERT INTO private.media_upload_grants(bucket_id,object_path,owner_id,purpose,post_id,sha256,byte_size,mime_type,expires_epoch,expires_at)
  VALUES(bucket,p_object_path,actor,p_purpose,p_post_id,p_sha256,p_bytes,mime,p_expires_at,to_timestamp(p_expires_at));
 END IF;
 RETURN jsonb_build_object('issued',true);
END $$;

CREATE FUNCTION private.media_metadata_matches(_metadata jsonb,_size bigint,_mime text,_complete boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(_metadata->>'mimetype'=_mime AND
  CASE WHEN _complete THEN _metadata->>'size'=_size::text
   ELSE COALESCE(_metadata->>'size',_metadata->>'contentLength')=_size::text END,false)
$$;

CREATE FUNCTION private.media_insert_allowed(_bucket text,_path text,_metadata jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM private.media_upload_grants g WHERE g.bucket_id=_bucket AND g.object_path=_path
  AND g.owner_id=auth.uid() AND g.consumed_at IS NULL AND g.expires_at>clock_timestamp()
  AND private.media_owned_target(g.owner_id,g.purpose,g.object_path,g.post_id)
  AND private.media_metadata_matches(_metadata,g.byte_size,g.mime_type,false)
  AND EXISTS(SELECT 1 FROM private.media_attestation_keys WHERE singleton AND enabled))
$$;

CREATE FUNCTION private.media_guard_storage_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g private.media_upload_grants;
BEGIN
 IF NEW.bucket_id NOT IN('avatars','news-media') THEN RETURN NEW;END IF;
 SELECT * INTO g FROM private.media_upload_grants WHERE bucket_id=NEW.bucket_id AND object_path=NEW.name FOR UPDATE;
 IF NOT FOUND OR g.owner_id IS DISTINCT FROM auth.uid() OR g.consumed_at IS NOT NULL OR g.expires_at<=clock_timestamp()
  OR NOT private.media_owned_target(g.owner_id,g.purpose,g.object_path,g.post_id)
  OR NOT private.media_metadata_matches(NEW.metadata,g.byte_size,g.mime_type,false)
  OR NOT EXISTS(SELECT 1 FROM private.media_attestation_keys WHERE singleton AND enabled)
 THEN RAISE EXCEPTION 'MEDIA_UPLOAD_NOT_ALLOWED' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION private.media_consume_storage_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.bucket_id IN('avatars','news-media') THEN
  UPDATE private.media_upload_grants SET consumed_at=clock_timestamp()
   WHERE bucket_id=NEW.bucket_id AND object_path=NEW.name AND owner_id=auth.uid() AND consumed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEDIA_GRANT_REUSED' USING ERRCODE='42501';END IF;
 END IF;
 RETURN NEW;
END $$;
-- Storage v1.81.0 runs INSERT probes inside rollback-only savepoints, restoring
-- the consumed flag. Its final INSERT is atomic with consumption. No side-effect
-- in a policy; no permit is restored by object deletion or a repeated signature.
CREATE TRIGGER daon_media_guard_insert BEFORE INSERT ON storage.objects FOR EACH ROW EXECUTE FUNCTION private.media_guard_storage_insert();
CREATE TRIGGER daon_media_consume_insert AFTER INSERT ON storage.objects FOR EACH ROW EXECUTE FUNCTION private.media_consume_storage_insert();

DROP POLICY "Final avatars require verified promotion insert" ON storage.objects;
CREATE POLICY "Final media require attested insert" ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(bucket_id NOT IN('avatars','news-media') OR private.media_insert_allowed(bucket_id,name,metadata));
-- Existing avatar UPDATE block and owned SELECT/DELETE policies remain intact.
CREATE POLICY "Final news media cannot be overwritten" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(bucket_id<>'news-media') WITH CHECK(bucket_id<>'news-media');
CREATE POLICY "News media attested owner insert" ON storage.objects FOR INSERT TO authenticated
 WITH CHECK(bucket_id='news-media' AND private.media_insert_allowed(bucket_id,name,metadata));
CREATE POLICY "News media owner read" ON storage.objects FOR SELECT TO authenticated
 USING(bucket_id='news-media' AND (storage.foldername(name))[1]=auth.uid()::text);
CREATE POLICY "News media owner cleanup" ON storage.objects FOR DELETE TO authenticated
 USING(bucket_id='news-media' AND (storage.foldername(name))[1]=auth.uid()::text);
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('news-media','news-media',false,5242880,ARRAY['image/png','image/jpeg','image/webp'])
 ON CONFLICT(id) DO NOTHING;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='news-media' AND NOT public AND file_size_limit=5242880 AND allowed_mime_types @> ARRAY['image/png','image/jpeg','image/webp']) THEN RAISE EXCEPTION 'MEDIA_BUCKET_CONFIGURATION_CONFLICT';END IF;
END $$;

CREATE FUNCTION public.confirm_media_upload(p_purpose text,p_object_path text,p_sha256 text,p_bytes bigint,p_expires_at bigint,p_signature text,p_post_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=auth.uid();bucket text;canonical text;g private.media_upload_grants;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501';END IF;
 IF NOT private.media_owned_target(actor,p_purpose,p_object_path,p_post_id) THEN RAISE EXCEPTION 'MEDIA_TARGET_FORBIDDEN' USING ERRCODE='42501';END IF;
 bucket:=CASE p_purpose WHEN 'avatar' THEN 'avatars' ELSE 'news-media' END;
 SELECT * INTO g FROM private.media_upload_grants WHERE bucket_id=bucket AND object_path=p_object_path FOR UPDATE;
 IF NOT FOUND OR g.owner_id<>actor OR g.purpose<>p_purpose OR g.post_id IS DISTINCT FROM p_post_id OR g.sha256 IS DISTINCT FROM p_sha256 OR g.byte_size IS DISTINCT FROM p_bytes OR g.expires_epoch IS DISTINCT FROM p_expires_at OR g.consumed_at IS NULL OR g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'MEDIA_CONFIRMATION_INVALID';END IF;
 canonical:=array_to_string(ARRAY['v1-confirm',actor::text,p_purpose,bucket,p_object_path,COALESCE(p_post_id::text,''),p_sha256,p_bytes::text,p_expires_at::text],E'\n');
 -- The application signs only AFTER downloading and hashing the actual bytes.
 -- PostgreSQL metadata alone is never proof that the file was decoded or hashed.
 IF NOT private.media_signature_valid(canonical,p_signature) OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id=bucket AND o.name=p_object_path AND private.media_metadata_matches(o.metadata,g.byte_size,g.mime_type,true)) THEN RAISE EXCEPTION 'MEDIA_CONFIRMATION_INVALID' USING ERRCODE='42501';END IF;
 UPDATE private.media_upload_grants SET verified_at=COALESCE(verified_at,clock_timestamp()) WHERE bucket_id=bucket AND object_path=p_object_path;
 RETURN jsonb_build_object('verified',true);
END $$;

CREATE FUNCTION private.media_upload_verified(_owner uuid,_purpose text,_path text,_post uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT _owner=auth.uid() AND EXISTS(SELECT 1 FROM private.media_upload_grants g JOIN storage.objects o ON o.bucket_id=g.bucket_id AND o.name=g.object_path
  WHERE g.owner_id=_owner AND g.purpose=_purpose AND g.object_path=_path AND g.post_id IS NOT DISTINCT FROM _post
  AND g.consumed_at IS NOT NULL AND g.verified_at IS NOT NULL AND private.media_metadata_matches(o.metadata,g.byte_size,g.mime_type,true))
$$;
CREATE FUNCTION private.media_guard_profile_avatar() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.avatar_url IS NOT DISTINCT FROM OLD.avatar_url THEN RETURN NEW;END IF;
 IF NEW.avatar_url IS NULL THEN RETURN NEW;END IF;
 IF NEW.user_id IS DISTINCT FROM auth.uid() OR NOT private.media_upload_verified(NEW.user_id,'avatar',NEW.avatar_url,NULL) THEN RAISE EXCEPTION 'MEDIA_AVATAR_UNVERIFIED' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER media_guard_profile_avatar BEFORE INSERT OR UPDATE OF avatar_url ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.media_guard_profile_avatar();

CREATE OR REPLACE FUNCTION public.avatar_upload_capability()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('available',EXISTS(SELECT 1 FROM private.media_attestation_keys WHERE singleton AND enabled));
END $$;
REVOKE ALL ON FUNCTION public.avatar_upload_capability() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.avatar_upload_capability() TO authenticated;
REVOKE ALL ON FUNCTION public.issue_media_upload(text,text,text,bigint,bigint,text,uuid),public.confirm_media_upload(text,text,text,bigint,bigint,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.issue_media_upload(text,text,text,bigint,bigint,text,uuid),public.confirm_media_upload(text,text,text,bigint,bigint,text,uuid) TO authenticated;
REVOKE ALL ON FUNCTION private.media_signature_valid(text,text),private.media_owned_target(uuid,text,text,uuid),private.media_metadata_matches(jsonb,bigint,text,boolean),private.media_insert_allowed(text,text,jsonb),private.media_guard_storage_insert(),private.media_consume_storage_insert(),private.media_upload_verified(uuid,text,text,uuid),private.media_guard_profile_avatar() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.media_insert_allowed(text,text,jsonb) TO authenticated;
COMMIT;
