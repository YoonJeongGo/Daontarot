-- Personal input records only. No fortune/compatibility calculation or provider activation.
BEGIN;
CREATE TABLE private.fortune_records (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id),
 kind text NOT NULL CHECK(kind IN ('daily','compatibility')), input jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fortune_records_owner ON private.fortune_records(owner_id,updated_at DESC,id);
CREATE TABLE private.fortune_record_requests (
 owner_id uuid NOT NULL REFERENCES auth.users(id), request_id uuid NOT NULL, action text NOT NULL CHECK(action IN ('save','delete')),
 record_id uuid NOT NULL, payload_hash text, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner_id,request_id)
);
ALTER TABLE private.fortune_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.fortune_record_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.fortune_records,private.fortune_record_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.fortune_valid_person(_person jsonb) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE birthday date;
BEGIN
 IF _person IS NULL OR jsonb_typeof(_person)<>'object' OR NOT(_person ?& ARRAY['birthDate','birthTime','sex'])
 OR _person-ARRAY['birthDate','birthTime','sex']<>'{}'::jsonb OR jsonb_typeof(_person->'birthDate')<>'string'
 OR (_person->>'birthDate') !~ '^\d{4}-\d{2}-\d{2}$' OR jsonb_typeof(_person->'sex')<>'string'
 OR (_person->>'sex') NOT IN ('unspecified','female','male') THEN RETURN false; END IF;
 birthday:=(_person->>'birthDate')::date;
 IF to_char(birthday,'YYYY-MM-DD')<>_person->>'birthDate' OR birthday>(now() AT TIME ZONE 'Asia/Seoul')::date OR birthday<date '0001-01-01' THEN RETURN false; END IF;
 IF _person->'birthTime'<>'null'::jsonb AND (jsonb_typeof(_person->'birthTime')<>'string' OR (_person->>'birthTime') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN RETURN false; END IF;
 RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
CREATE FUNCTION private.fortune_valid_input(_kind text,_input jsonb) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,private,pg_temp AS $$
DECLARE person jsonb;
BEGIN
 IF _kind IS NULL OR _kind NOT IN ('daily','compatibility') OR _input IS NULL OR jsonb_typeof(_input)<>'object'
 OR NOT(_input ?& ARRAY['label','calendar','people','relationship','consent']) OR _input-ARRAY['label','calendar','people','relationship','consent']<>'{}'::jsonb
 OR jsonb_typeof(_input->'label')<>'string' OR char_length(_input->>'label')>40
 OR _input->>'calendar'<>'solar' OR jsonb_typeof(_input->'calendar')<>'string' OR _input->'consent'<>'true'::jsonb
 OR jsonb_typeof(_input->'people')<>'array' THEN RETURN false; END IF;
 IF jsonb_array_length(_input->'people')<>(CASE WHEN _kind='daily' THEN 1 ELSE 2 END) THEN RETURN false; END IF;
 IF (_kind='daily' AND _input->'relationship'<>'null'::jsonb) OR (_kind='compatibility' AND (jsonb_typeof(_input->'relationship')<>'string' OR _input->>'relationship' NOT IN ('romantic','friend','family','work','other'))) THEN RETURN false; END IF;
 FOR person IN SELECT value FROM jsonb_array_elements(_input->'people') LOOP IF NOT private.fortune_valid_person(person) THEN RETURN false; END IF; END LOOP;
 RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
CREATE FUNCTION private.fortune_record_json(_r private.fortune_records) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',_r.id,'kind',_r.kind,'input',_r.input,'revision',_r.revision,'createdAt',_r.created_at,'updatedAt',_r.updated_at,'resultStatus','calculation_unavailable','result',NULL)
$$;
CREATE FUNCTION public.fortune_record_list(_kind text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,private,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); items jsonb;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'FORTUNE_AUTH_REQUIRED'; END IF;
 IF _kind IS NULL OR _kind NOT IN ('daily','compatibility') THEN RAISE EXCEPTION 'FORTUNE_INVALID'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'label',r.input->>'label','revision',r.revision,'createdAt',r.created_at,'updatedAt',r.updated_at,'resultStatus','calculation_unavailable') ORDER BY r.updated_at DESC,r.id),'[]'::jsonb)
 INTO items FROM private.fortune_records r WHERE owner_id=actor AND kind=_kind;
 RETURN jsonb_build_object('actorId',actor,'items',items);
END $$;
CREATE FUNCTION public.fortune_record_get(_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,private,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); r private.fortune_records;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'FORTUNE_AUTH_REQUIRED'; END IF;
 SELECT * INTO r FROM private.fortune_records WHERE id=_id AND owner_id=actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'FORTUNE_NOT_FOUND'; END IF;
 RETURN jsonb_build_object('actorId',actor,'record',private.fortune_record_json(r));
END $$;
CREATE FUNCTION public.fortune_record_save(_id uuid,_kind text,_input jsonb,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); r private.fortune_records; previous private.fortune_record_requests; fingerprint text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'FORTUNE_AUTH_REQUIRED'; END IF;
 IF _request_id IS NULL OR _expected_revision IS NULL OR NOT private.fortune_valid_input(_kind,_input) THEN RAISE EXCEPTION 'FORTUNE_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('fortune-record:'||actor::text,0));
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(_id,_kind,_input,_expected_revision)::text,'UTF8')),'hex');
 SELECT * INTO previous FROM private.fortune_record_requests WHERE owner_id=actor AND request_id=_request_id;
 IF FOUND THEN
  IF previous.action<>'save' THEN RAISE EXCEPTION 'FORTUNE_REQUEST_CONFLICT'; END IF;
  SELECT * INTO r FROM private.fortune_records WHERE id=previous.record_id AND owner_id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'FORTUNE_DELETED'; END IF;
  IF previous.payload_hash IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'FORTUNE_REQUEST_CONFLICT'; END IF;
  RETURN jsonb_build_object('actorId',actor,'record',private.fortune_record_json(r),'duplicate',true);
 END IF;
 IF _id IS NULL THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'FORTUNE_CONFLICT'; END IF;
  IF (SELECT count(*) FROM private.fortune_records WHERE owner_id=actor)>=100 THEN RAISE EXCEPTION 'FORTUNE_LIMIT'; END IF;
  INSERT INTO private.fortune_records(owner_id,kind,input) VALUES(actor,_kind,_input) RETURNING * INTO r;
 ELSE
  SELECT * INTO r FROM private.fortune_records WHERE id=_id AND owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FORTUNE_NOT_FOUND'; END IF;
  IF r.revision<>_expected_revision THEN RAISE EXCEPTION 'FORTUNE_CONFLICT'; END IF;
  IF r.kind<>_kind THEN RAISE EXCEPTION 'FORTUNE_INVALID'; END IF;
  UPDATE private.fortune_records SET input=_input,revision=revision+1,updated_at=now() WHERE id=_id AND owner_id=actor RETURNING * INTO r;
 END IF;
 INSERT INTO private.fortune_record_requests(owner_id,request_id,action,record_id,payload_hash) VALUES(actor,_request_id,'save',r.id,fingerprint);
 RETURN jsonb_build_object('actorId',actor,'record',private.fortune_record_json(r),'duplicate',false);
END $$;
CREATE FUNCTION public.fortune_record_delete(_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,private,public,pg_temp AS $$
DECLARE actor uuid:=auth.uid(); r private.fortune_records; previous private.fortune_record_requests; fingerprint text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'FORTUNE_AUTH_REQUIRED'; END IF;
 IF _id IS NULL OR _request_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'FORTUNE_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('fortune-record:'||actor::text,0));
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(_id,_expected_revision)::text,'UTF8')),'hex');
 SELECT * INTO previous FROM private.fortune_record_requests WHERE owner_id=actor AND request_id=_request_id;
 IF FOUND THEN
  IF previous.action<>'delete' OR previous.record_id<>_id OR previous.payload_hash IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'FORTUNE_REQUEST_CONFLICT'; END IF;
  RETURN jsonb_build_object('actorId',actor,'id',_id,'deleted',true,'duplicate',true);
 END IF;
 SELECT * INTO r FROM private.fortune_records WHERE id=_id AND owner_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'FORTUNE_NOT_FOUND'; END IF;
 IF r.revision<>_expected_revision THEN RAISE EXCEPTION 'FORTUNE_CONFLICT'; END IF;
 DELETE FROM private.fortune_records WHERE id=_id AND owner_id=actor;
 -- Retain only request tombstones; remove all hashes derived from the deleted birth information.
 UPDATE private.fortune_record_requests SET payload_hash=NULL WHERE owner_id=actor AND record_id=_id AND action='save';
 INSERT INTO private.fortune_record_requests(owner_id,request_id,action,record_id,payload_hash) VALUES(actor,_request_id,'delete',_id,fingerprint);
 RETURN jsonb_build_object('actorId',actor,'id',_id,'deleted',true,'duplicate',false);
END $$;
REVOKE ALL ON FUNCTION private.fortune_valid_person(jsonb),private.fortune_valid_input(text,jsonb),private.fortune_record_json(private.fortune_records) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.fortune_record_list(text),public.fortune_record_get(uuid),public.fortune_record_save(uuid,text,jsonb,integer,uuid),public.fortune_record_delete(uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fortune_record_list(text),public.fortune_record_get(uuid),public.fortune_record_save(uuid,text,jsonb,integer,uuid),public.fortune_record_delete(uuid,integer,uuid) TO authenticated;
COMMIT;
