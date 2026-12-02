-- Append 158 (after the separately reviewed FAQ audience migration).
-- Dedicated server signing key is deliberately NOT installed by this migration.
-- No Auth user, password, PKCE verifier, authorization code or token is stored here.
BEGIN;
CREATE TABLE private.recovery_ledger_keys (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 key_id text NOT NULL CHECK(key_id='recovery-local-v2'),
 secret_hex text NOT NULL CHECK(secret_hex ~ '^[0-9a-f]{64}$'),
 enabled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.recovery_requests (
 request_id uuid PRIMARY KEY,
 browser_hash text NOT NULL CHECK(browser_hash ~ '^[0-9a-f]{64}$'),
 address_hash text NOT NULL CHECK(address_hash ~ '^[0-9a-f]{64}$'),
 owner_instance uuid NOT NULL,
 subject_hash text CHECK(subject_hash IS NULL OR subject_hash ~ '^[0-9a-f]{64}$'),
 policy_version text NOT NULL CHECK(policy_version='recovery-local-v2'),
 state text NOT NULL CHECK(state IN('requesting','accepted','disabled','request_failed','request_unknown',
  'exchanging','ready','changing','complete','expired','invalid','restart_invalid','change_unknown')),
 request_result text CHECK(request_result IN('accepted','disabled','failed')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 retain_until timestamptz NOT NULL,
 owner_lease_until timestamptz NOT NULL,
 updated_at timestamptz NOT NULL,
 CHECK(expires_at>created_at AND retain_until>expires_at)
);
CREATE INDEX recovery_requests_browser_recent ON private.recovery_requests(browser_hash,created_at);
CREATE INDEX recovery_requests_address_recent ON private.recovery_requests(address_hash,created_at);
CREATE TABLE private.recovery_gateway_nonces (
 nonce uuid PRIMARY KEY, expires_at timestamptz NOT NULL
);
ALTER TABLE private.recovery_ledger_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.recovery_gateway_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.recovery_ledger_keys,private.recovery_requests,private.recovery_gateway_nonces
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.recovery_signature_valid(_message text,_signature text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE key_hex text;crypto_schema text;expected bytea;provided bytea;difference integer:=0;i integer;
BEGIN
 IF _message IS NULL OR octet_length(_message)>8192 OR _signature IS NULL OR _signature!~'^[0-9a-f]{64}$' THEN RETURN false;END IF;
 SELECT secret_hex INTO key_hex FROM private.recovery_ledger_keys WHERE singleton AND enabled AND key_id='recovery-local-v2';
 IF key_hex IS NULL THEN RETURN false;END IF;
 SELECT n.nspname INTO crypto_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pgcrypto';
 IF crypto_schema IS NULL THEN RETURN false;END IF;
 EXECUTE format('SELECT %I.hmac(convert_to($1,''UTF8''),decode($2,''hex''),''sha256'')',crypto_schema)
 INTO expected USING _message,key_hex;
 provided:=decode(_signature,'hex');
 FOR i IN 0..31 LOOP difference:=difference | (get_byte(expected,i) # get_byte(provided,i));END LOOP;
 RETURN difference=0;
END $$;

-- This gateway authorizes only the private recovery request state machine.
-- It cannot read/change auth.users, profiles, roles, arbitrary tables or passwords.
CREATE FUNCTION public.recovery_ledger_gateway(_envelope text,_signature text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e jsonb;p jsonb;op text;instant timestamptz;nonce uuid;instance uuid;
 rid uuid;bh text;ah text;sh text;outcome text;r private.recovery_requests;owned boolean;
BEGIN
 IF NOT private.recovery_signature_valid(_envelope,_signature) THEN RAISE EXCEPTION 'RECOVERY_STORE_UNAVAILABLE' USING ERRCODE='42501';END IF;
 BEGIN
  e:=_envelope::jsonb;
  IF jsonb_typeof(e)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(e))<>6
   OR NOT(e ?& ARRAY['version','operation','nonce','issuedAt','instance','payload'])
   OR e->>'version' IS DISTINCT FROM 'recovery-local-v2' OR jsonb_typeof(e->'payload')<>'object'
   THEN RAISE EXCEPTION 'invalid envelope';END IF;
  instant:=(e->>'issuedAt')::timestamptz;nonce:=(e->>'nonce')::uuid;instance:=(e->>'instance')::uuid;
  op:=e->>'operation';p:=e->'payload';
 EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END;
 IF instant IS NULL OR nonce IS NULL OR instance IS NULL OR abs(extract(epoch FROM clock_timestamp()-instant))>60
  OR op IS NULL OR op NOT IN('begin','finish_request','status','claim_exchange','finish_exchange','claim_change','authorize_change','finish_change','heartbeat','stats')
 THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
 -- Serialize the bounded trial ledger, including count+insert and all CAS operations.
 PERFORM pg_advisory_xact_lock(17850631,20403);
 instant:=clock_timestamp();
 DELETE FROM private.recovery_gateway_nonces WHERE expires_at<=instant;
 INSERT INTO private.recovery_gateway_nonces(nonce,expires_at) VALUES(nonce,instant+interval '2 minutes') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'RECOVERY_STORE_REPLAY';END IF;
 -- Expiry and dead-owner invalidation retain rate-limit history until retention ends.
 UPDATE private.recovery_requests SET state=CASE WHEN state='changing' THEN 'change_unknown' ELSE 'expired' END,
  subject_hash=NULL,revision=revision+1,updated_at=instant
 WHERE expires_at<=instant AND state IN('requesting','accepted','exchanging','ready','changing');
 UPDATE private.recovery_requests SET state=CASE WHEN state='changing' THEN 'change_unknown'
  WHEN state='requesting' THEN 'request_unknown' ELSE 'restart_invalid' END,
  subject_hash=NULL,revision=revision+1,updated_at=instant,
  request_result=CASE WHEN state='requesting' THEN 'failed' ELSE request_result END
 WHERE owner_lease_until<=instant AND state IN('requesting','accepted','exchanging','ready','changing');
 DELETE FROM private.recovery_requests WHERE retain_until<=instant;
 IF op='heartbeat' THEN
  IF p<>'{}'::jsonb THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  UPDATE private.recovery_requests SET owner_lease_until=instant+interval '15 seconds'
   WHERE owner_instance=instance AND state IN('requesting','accepted','exchanging','ready','changing') AND owner_lease_until>instant;
  RETURN jsonb_build_object('status','ok');
 ELSIF op='stats' THEN
  IF p<>'{}'::jsonb THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  RETURN jsonb_build_object('rows',(SELECT count(*) FROM private.recovery_requests),
   'ready',(SELECT count(*) FROM private.recovery_requests WHERE state='ready'));
 END IF;
 BEGIN
  rid:=(p->>'requestId')::uuid;bh:=p->>'browserHash';
  IF rid IS NULL OR bh IS NULL OR bh!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid binding';END IF;
 EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END;
 SELECT * INTO r FROM private.recovery_requests WHERE request_id=rid FOR UPDATE;
 IF op='begin' THEN
  ah:=p->>'addressHash';
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>4 OR NOT(p ?& ARRAY['requestId','browserHash','addressHash','enabled'])
    OR ah IS NULL OR ah!~'^[0-9a-f]{64}$' OR jsonb_typeof(p->'enabled')<>'boolean' THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.request_id IS NOT NULL THEN
   IF r.browser_hash<>bh OR r.address_hash<>ah THEN RETURN jsonb_build_object('status','invalid');END IF;
   RETURN jsonb_build_object('status','existing','state',r.state,'result',r.request_result,'owned',r.owner_instance=instance,'expiresAt',r.expires_at);
  END IF;
  IF (SELECT count(*) FROM private.recovery_requests)>=256
   OR (SELECT count(*) FROM private.recovery_requests WHERE created_at>instant-interval '15 minutes')>=20
   OR (SELECT count(*) FROM private.recovery_requests WHERE browser_hash=bh AND created_at>instant-interval '15 minutes')>=3
   OR (SELECT count(*) FROM private.recovery_requests WHERE address_hash=ah AND created_at>instant-interval '15 minutes')>=3
   THEN RETURN jsonb_build_object('status','limited');END IF;
  INSERT INTO private.recovery_requests(request_id,browser_hash,address_hash,owner_instance,policy_version,state,request_result,
   created_at,expires_at,retain_until,owner_lease_until,updated_at)
  VALUES(rid,bh,ah,instance,'recovery-local-v2',CASE WHEN (p->>'enabled')::boolean THEN 'requesting' ELSE 'disabled' END,
   CASE WHEN (p->>'enabled')::boolean THEN NULL ELSE 'disabled' END,
   instant,instant+interval '10 minutes',instant+interval '1 hour',instant+interval '15 seconds',instant);
  RETURN jsonb_build_object('status','created','state',CASE WHEN (p->>'enabled')::boolean THEN 'requesting' ELSE 'disabled' END,'owned',true,'expiresAt',instant+interval '10 minutes');
 END IF;
 IF r.request_id IS NULL OR r.browser_hash<>bh THEN RETURN jsonb_build_object('status','invalid');END IF;
 owned:=r.owner_instance=instance;
 IF op='status' THEN
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>2 THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  RETURN jsonb_build_object('status','state','state',r.state,'owned',owned,'expiresAt',r.expires_at);
 END IF;
 IF r.state IN('expired','complete','invalid','restart_invalid','request_failed','request_unknown','change_unknown','disabled') THEN
  RETURN jsonb_build_object('status','state','state',r.state,'owned',owned,'expiresAt',r.expires_at);
 END IF;
 IF NOT owned THEN RETURN jsonb_build_object('status','foreign_owner','state',r.state,'owned',false);END IF;
 IF op='finish_request' THEN
  outcome:=p->>'outcome';
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>3 OR outcome IS NULL OR outcome NOT IN('accepted','request_failed','request_unknown') THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.state<>'requesting' THEN RETURN jsonb_build_object('status','conflict','state',r.state);END IF;
  UPDATE private.recovery_requests SET state=outcome,request_result=CASE WHEN outcome='accepted' THEN 'accepted' ELSE 'failed' END,
   revision=revision+1,updated_at=instant,owner_lease_until=instant+interval '15 seconds' WHERE request_id=rid;
 ELSIF op='claim_exchange' THEN
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>2 THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.state<>'accepted' THEN RETURN jsonb_build_object('status','conflict','state',r.state);END IF;
  UPDATE private.recovery_requests SET state='exchanging',revision=revision+1,updated_at=instant,owner_lease_until=instant+interval '15 seconds' WHERE request_id=rid;
  RETURN jsonb_build_object('status','claimed','state','exchanging');
 ELSIF op='finish_exchange' THEN
  outcome:=p->>'outcome';sh:=p->>'subjectHash';
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>4 OR outcome IS NULL OR outcome NOT IN('ready','invalid') OR
   (outcome='ready' AND (sh IS NULL OR sh!~'^[0-9a-f]{64}$')) THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.state<>'exchanging' THEN RETURN jsonb_build_object('status','conflict','state',r.state);END IF;
  UPDATE private.recovery_requests SET state=outcome,subject_hash=CASE WHEN outcome='ready' THEN sh ELSE NULL END,
   revision=revision+1,updated_at=instant,owner_lease_until=instant+interval '15 seconds' WHERE request_id=rid;
 ELSIF op='claim_change' THEN
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>2 THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.state<>'ready' THEN RETURN jsonb_build_object('status','conflict','state',r.state);END IF;
  UPDATE private.recovery_requests SET state='changing',revision=revision+1,updated_at=instant,owner_lease_until=instant+interval '15 seconds' WHERE request_id=rid;
  RETURN jsonb_build_object('status','claimed','state','changing');
 ELSIF op='authorize_change' THEN
  sh:=p->>'subjectHash';
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>3 OR sh IS NULL OR sh!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.state<>'changing' OR r.subject_hash IS DISTINCT FROM sh THEN RETURN jsonb_build_object('status','conflict','state',r.state);END IF;
  UPDATE private.recovery_requests SET owner_lease_until=instant+interval '15 seconds' WHERE request_id=rid;
  RETURN jsonb_build_object('status','authorized','state','changing');
 ELSIF op='finish_change' THEN
  outcome:=p->>'outcome';
  IF (SELECT count(*) FROM jsonb_object_keys(p))<>3 OR outcome IS NULL OR outcome NOT IN('complete','invalid','change_unknown') THEN RAISE EXCEPTION 'RECOVERY_STORE_INVALID';END IF;
  IF r.state<>'changing' THEN RETURN jsonb_build_object('status','conflict','state',r.state);END IF;
  UPDATE private.recovery_requests SET state=outcome,subject_hash=NULL,revision=revision+1,updated_at=instant WHERE request_id=rid;
 ELSE RAISE EXCEPTION 'RECOVERY_STORE_INVALID';
 END IF;
 RETURN jsonb_build_object('status','updated','state',outcome,'owned',true);
END $$;
REVOKE ALL ON FUNCTION private.recovery_signature_valid(text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.recovery_ledger_gateway(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.recovery_ledger_gateway(text,text) TO anon;
COMMIT;
