-- Multi-turn conversation foundation only. No provider, key, fake answer or
-- production enablement is installed. Existing one-shot tarot is unchanged.
BEGIN;
CREATE TABLE private.ai_conversation_settings(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),enabled boolean NOT NULL DEFAULT false,secret_hex text CHECK(secret_hex IS NULL OR secret_hex~'^[0-9a-f]{64}$'));
INSERT INTO private.ai_conversation_settings(singleton) VALUES(true);
CREATE TABLE private.ai_rooms(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id),persona text NOT NULL CHECK(persona IN('mind','daily')),
 title text NOT NULL CHECK(char_length(title)<=100),revision integer NOT NULL DEFAULT 1,last_seq integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),deleted_at timestamptz,
 create_request uuid NOT NULL,UNIQUE(owner_id,create_request)
);
CREATE TABLE private.ai_turns(
 request_id uuid NOT NULL,owner_id uuid NOT NULL REFERENCES auth.users(id),room_id uuid NOT NULL REFERENCES private.ai_rooms(id),
 prompt_hash text NOT NULL CHECK(prompt_hash~'^[0-9a-f]{64}$'),status text NOT NULL CHECK(status IN('running','completed','failed','cancelled','deleted')),
 claimed_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,model text,input_tokens integer,output_tokens integer,
 failure_code text,PRIMARY KEY(owner_id,request_id),UNIQUE(room_id,request_id)
);
CREATE TABLE private.ai_messages(
 room_id uuid NOT NULL REFERENCES private.ai_rooms(id),seq integer NOT NULL,request_id uuid NOT NULL,
 role text NOT NULL CHECK(role IN('user','assistant')),body text NOT NULL CHECK(char_length(body)<=8000),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(room_id,seq),UNIQUE(room_id,request_id,role)
);
CREATE INDEX ON private.ai_rooms(owner_id,updated_at DESC,id);
CREATE INDEX ON private.ai_turns(owner_id,claimed_at DESC);
ALTER TABLE private.ai_conversation_settings ENABLE ROW LEVEL SECURITY;ALTER TABLE private.ai_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_turns ENABLE ROW LEVEL SECURITY;ALTER TABLE private.ai_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ai_conversation_settings,private.ai_rooms,private.ai_turns,private.ai_messages FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.ai_room_json(r private.ai_rooms) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',r.id,'persona',r.persona,'title',r.title,'revision',r.revision,'createdAt',r.created_at,'updatedAt',r.updated_at,'messageCount',r.last_seq)
$$;
CREATE FUNCTION private.ai_proof_valid(_message text,_signature text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE secret text;schema_name text;expected bytea;supplied bytea;diff integer:=0;i integer;
BEGIN
 IF _signature IS NULL OR _signature!~'^[0-9a-f]{64}$' OR _message IS NULL THEN RETURN false;END IF;
 SELECT secret_hex INTO secret FROM private.ai_conversation_settings WHERE singleton;
 IF secret IS NULL THEN RETURN false;END IF;
 SELECT n.nspname INTO schema_name FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pgcrypto';
 IF schema_name IS NULL THEN RETURN false;END IF;
 EXECUTE format('SELECT %I.hmac(convert_to($1,''UTF8''),decode($2,''hex''),''sha256'')',schema_name) INTO expected USING _message,secret;
 supplied:=decode(_signature,'hex');FOR i IN 0..31 LOOP diff:=diff|(get_byte(expected,i)#get_byte(supplied,i));END LOOP;RETURN diff=0;
END $$;
REVOKE ALL ON FUNCTION private.ai_room_json(private.ai_rooms),private.ai_proof_valid(text,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ai_create_room(_persona text,_title text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;
BEGIN
 IF _persona IS NULL OR _persona NOT IN('mind','daily') OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 100 OR _title!~'[^[:space:]]' OR _request_id IS NULL THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ai-room:'||actor::text,0));
 SELECT * INTO r FROM private.ai_rooms WHERE owner_id=actor AND create_request=_request_id;
 IF FOUND THEN
  IF r.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'AI_DELETED';END IF;
  IF r.persona<>_persona OR r.title<>btrim(_title) THEN RAISE EXCEPTION 'AI_CONFLICT';END IF;
  RETURN private.ai_room_json(r);
 END IF;
 IF (SELECT count(*) FROM private.ai_rooms WHERE owner_id=actor AND deleted_at IS NULL)>=50 OR (SELECT count(*) FROM private.ai_rooms WHERE owner_id=actor AND created_at>now()-interval '24 hours')>=10 THEN RAISE EXCEPTION 'AI_RATE_LIMIT';END IF;
 INSERT INTO private.ai_rooms(owner_id,persona,title,create_request) VALUES(actor,_persona,btrim(_title),_request_id) RETURNING * INTO r;RETURN private.ai_room_json(r);
END $$;
CREATE FUNCTION public.ai_list_rooms(_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();items jsonb;total integer;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 SELECT count(*) INTO total FROM private.ai_rooms WHERE owner_id=actor AND deleted_at IS NULL;
 SELECT COALESCE(jsonb_agg(private.ai_room_json(r) ORDER BY r.updated_at DESC,r.id),'[]') INTO items FROM(SELECT * FROM private.ai_rooms WHERE owner_id=actor AND deleted_at IS NULL ORDER BY updated_at DESC,id LIMIT 10 OFFSET (_page-1)*10)r;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',10);
END $$;
CREATE FUNCTION public.ai_get_room(_id uuid,_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;items jsonb;
BEGIN
 IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 SELECT * INTO r FROM private.ai_rooms WHERE id=_id AND owner_id=actor AND deleted_at IS NULL;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('seq',m.seq,'role',m.role,'body',m.body,'createdAt',m.created_at,'requestId',m.request_id,'status',CASE WHEN t.status='running' AND t.claimed_at<now()-interval '2 minutes' THEN 'unknown' ELSE t.status END) ORDER BY m.seq),'[]') INTO items FROM(SELECT * FROM private.ai_messages WHERE room_id=r.id ORDER BY seq LIMIT 20 OFFSET (_page-1)*20)m JOIN private.ai_turns t ON t.room_id=m.room_id AND t.request_id=m.request_id;
 RETURN jsonb_build_object('room',private.ai_room_json(r),'messages',items,'total',r.last_seq,'page',_page,'size',20,'pendingRequest',(SELECT request_id FROM private.ai_turns WHERE room_id=r.id AND status='running' ORDER BY claimed_at LIMIT 1));
END $$;
CREATE FUNCTION public.ai_turn_status(_room_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;t private.ai_turns;m private.ai_messages;
BEGIN
 SELECT * INTO r FROM private.ai_rooms WHERE id=_room_id AND owner_id=actor AND deleted_at IS NULL;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 SELECT * INTO t FROM private.ai_turns WHERE owner_id=actor AND room_id=r.id AND request_id=_request_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','missing');END IF;
 SELECT * INTO m FROM private.ai_messages WHERE room_id=r.id AND request_id=t.request_id AND role='assistant';
 RETURN jsonb_build_object('status',CASE WHEN t.status='running' AND t.claimed_at<now()-interval '2 minutes' THEN 'unknown' ELSE t.status END,'reply',CASE WHEN t.status='completed' THEN m.body END,'revision',r.revision,'promptHash',t.prompt_hash);
END $$;
CREATE FUNCTION public.ai_claim_turn(_room_id uuid,_body text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;t private.ai_turns;hash text;history jsonb;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 2000 OR _body!~'[^[:space:]]' OR _expected_revision IS NULL OR _request_id IS NULL THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 hash:=encode(sha256(convert_to(btrim(_body),'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended('ai-turn:'||actor::text,0));
 SELECT * INTO r FROM private.ai_rooms WHERE id=_room_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 SELECT * INTO t FROM private.ai_turns WHERE owner_id=actor AND request_id=_request_id;
 IF FOUND THEN
  IF t.room_id<>r.id OR t.prompt_hash<>hash THEN RAISE EXCEPTION 'AI_CONFLICT';END IF;
  RETURN public.ai_turn_status(r.id,_request_id);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM private.ai_conversation_settings WHERE singleton AND enabled AND secret_hex IS NOT NULL) THEN RAISE EXCEPTION 'AI_UNAVAILABLE';END IF;
 IF r.revision<>_expected_revision THEN RAISE EXCEPTION 'AI_CONFLICT';END IF;
 IF EXISTS(SELECT 1 FROM private.ai_turns WHERE room_id=r.id AND status='running') THEN RAISE EXCEPTION 'AI_RUNNING';END IF;
 IF (SELECT count(*) FROM private.ai_turns WHERE owner_id=actor AND claimed_at>now()-interval '1 minute')>=5 OR (SELECT count(*) FROM private.ai_turns WHERE owner_id=actor AND claimed_at>now()-interval '24 hours')>=30 OR (SELECT count(*) FROM private.ai_turns WHERE room_id=r.id)>=20 THEN RAISE EXCEPTION 'AI_RATE_LIMIT';END IF;
 INSERT INTO private.ai_turns(owner_id,request_id,room_id,prompt_hash,status) VALUES(actor,_request_id,r.id,hash,'running');
 INSERT INTO private.ai_messages(room_id,seq,request_id,role,body) VALUES(r.id,r.last_seq+1,_request_id,'user',btrim(_body));
 UPDATE private.ai_rooms SET revision=revision+1,last_seq=last_seq+1,updated_at=now() WHERE id=r.id RETURNING * INTO r;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('role',m.role,'content',m.body) ORDER BY m.seq),'[]') INTO history FROM private.ai_messages m WHERE m.room_id=r.id AND (m.request_id=_request_id OR m.request_id IN(SELECT request_id FROM private.ai_turns WHERE room_id=r.id AND status='completed' ORDER BY claimed_at DESC,request_id DESC LIMIT 3));
 RETURN jsonb_build_object('status','claimed','persona',r.persona,'history',history,'promptHash',hash,'revision',r.revision);
END $$;
CREATE FUNCTION public.ai_complete_turn(_room_id uuid,_request_id uuid,_body text,_model text,_input_tokens integer,_output_tokens integer,_signature text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;t private.ai_turns;canonical text;
BEGIN
 IF _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 8000 OR _model IS NULL OR _model!~'^[A-Za-z0-9/_.:-]{1,120}$' OR _input_tokens IS NULL OR _output_tokens IS NULL OR _input_tokens NOT BETWEEN 0 AND 32768 OR _output_tokens NOT BETWEEN 0 AND 8192 THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 SELECT * INTO r FROM private.ai_rooms WHERE id=_room_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 SELECT * INTO t FROM private.ai_turns WHERE owner_id=actor AND room_id=r.id AND request_id=_request_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 canonical:=array_to_string(ARRAY['v1',actor::text,r.id::text,t.request_id::text,t.prompt_hash,encode(sha256(convert_to(btrim(_body),'UTF8')),'hex'),_model,_input_tokens::text,_output_tokens::text],E'\n');
 IF NOT private.ai_proof_valid(canonical,_signature) THEN RAISE EXCEPTION 'AI_PROOF_REQUIRED';END IF;
 IF t.status='completed' THEN RETURN public.ai_turn_status(r.id,t.request_id);END IF;
 IF t.status<>'running' THEN RAISE EXCEPTION 'AI_TERMINAL';END IF;
 INSERT INTO private.ai_messages(room_id,seq,request_id,role,body) VALUES(r.id,r.last_seq+1,t.request_id,'assistant',btrim(_body));
 UPDATE private.ai_turns SET status='completed',finished_at=now(),model=_model,input_tokens=_input_tokens,output_tokens=_output_tokens WHERE owner_id=actor AND request_id=t.request_id;
 UPDATE private.ai_rooms SET revision=revision+1,last_seq=last_seq+1,updated_at=now() WHERE id=r.id;
 RETURN public.ai_turn_status(r.id,t.request_id);
END $$;
CREATE FUNCTION public.ai_end_turn(_room_id uuid,_request_id uuid,_reason text DEFAULT 'cancelled') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;
BEGIN
 IF _reason IS NULL OR _reason NOT IN('cancelled','timeout','provider_failed','save_unknown','invalid_response') THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 SELECT * INTO r FROM private.ai_rooms WHERE id=_room_id AND owner_id=actor AND deleted_at IS NULL FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 UPDATE private.ai_turns SET status=CASE WHEN _reason='cancelled' THEN 'cancelled' ELSE 'failed' END,failure_code=_reason,finished_at=now() WHERE owner_id=actor AND room_id=r.id AND request_id=_request_id AND status='running';
 IF FOUND THEN UPDATE private.ai_rooms SET revision=revision+1,updated_at=now() WHERE id=r.id;END IF;
 RETURN public.ai_turn_status(r.id,_request_id);
END $$;
CREATE FUNCTION public.ai_delete_room(_id uuid,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();r private.ai_rooms;
BEGIN
 IF _request_id IS NULL THEN RAISE EXCEPTION 'AI_INVALID';END IF;
 SELECT * INTO r FROM private.ai_rooms WHERE id=_id AND owner_id=actor FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'AI_NOT_FOUND';END IF;
 IF r.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('id',r.id,'deleted',true);END IF;
 UPDATE private.ai_rooms SET title='',deleted_at=COALESCE(deleted_at,now()),revision=revision+1 WHERE id=r.id;
 UPDATE private.ai_messages SET body='' WHERE room_id=r.id;
 UPDATE private.ai_turns SET status='deleted',failure_code=NULL WHERE room_id=r.id;
 RETURN jsonb_build_object('id',r.id,'deleted',true);
END $$;
DO $$DECLARE r record;BEGIN FOR r IN SELECT p.oid::regprocedure fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('ai_create_room','ai_list_rooms','ai_get_room','ai_turn_status','ai_claim_turn','ai_complete_turn','ai_end_turn','ai_delete_room') LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',r.fn);EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated',r.fn);
END LOOP;END $$;
COMMIT;
