-- SQL159: isolated, inactive-provider state boundary. No seed, key material,
-- identity, session issuance, token or profile storage. The owner must separately
-- approve/install a dedicated key; absence of that key fails closed.
CREATE TABLE private.naver_boundary_keys (
  key_id text PRIMARY KEY CHECK (key_id = 'naver-boundary-v1'),
  secret_hex text NOT NULL CHECK (secret_hex ~ '^[a-f0-9]{64}$'),
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE private.naver_boundary_states (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  browser_hash text NOT NULL CHECK (browser_hash ~ '^[a-f0-9]{64}$'),
  session_hash text NOT NULL CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid,
  session_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('sign_in', 'link')),
  return_path text NOT NULL CHECK (return_path IN ('/mypage', '/account-settings')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes',
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'consumed', 'rejected', 'invalid', 'cancelled', 'superseded', 'account_changed', 'expired')),
  finished_at timestamptz,
  CHECK ((purpose = 'sign_in' AND user_id IS NULL AND session_id IS NULL) OR (purpose = 'link' AND user_id IS NOT NULL AND session_id IS NOT NULL)),
  CHECK ((outcome = 'pending') = (finished_at IS NULL))
);
CREATE INDEX naver_boundary_browser_pending_idx ON private.naver_boundary_states(browser_hash) WHERE outcome = 'pending';
ALTER TABLE private.naver_boundary_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.naver_boundary_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.naver_boundary_keys, private.naver_boundary_states FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.naver_boundary_action(p_payload text, p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, private
AS $$
DECLARE
  p jsonb; secret text; extension_schema text; expected text; now_at timestamptz := clock_timestamp();
  actor uuid; session uuid; old private.naver_boundary_states%ROWTYPE;
  operation text; browser text; state text; binding text; kind text;
BEGIN
  IF p_payload IS NULL OR length(p_payload) > 2048 OR p_signature IS NULL OR p_signature !~ '^[a-f0-9]{64}$' OR coalesce(auth.role(),'') NOT IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'NAVER_BOUNDARY_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT secret_hex INTO secret FROM private.naver_boundary_keys WHERE key_id='naver-boundary-v1' AND enabled;
  IF secret IS NULL THEN RAISE EXCEPTION 'NAVER_BOUNDARY_DISABLED' USING ERRCODE='42501'; END IF;
  SELECT n.nspname INTO extension_schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pgcrypto';
  IF extension_schema IS NULL THEN RAISE EXCEPTION 'NAVER_CRYPTO_UNAVAILABLE'; END IF;
  EXECUTE format('SELECT encode(%I.hmac(convert_to($1,''UTF8''),decode($2,''hex''),''sha256''),''hex'')', extension_schema)
    INTO expected USING 'action:naver-boundary-v1:' || p_payload, secret;
  IF expected IS DISTINCT FROM p_signature THEN RAISE EXCEPTION 'NAVER_BOUNDARY_DENIED' USING ERRCODE='42501'; END IF;
  p := p_payload::jsonb;
  IF jsonb_typeof(p) <> 'object' OR p->>'version' IS DISTINCT FROM 'naver-boundary-v1'
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('version','action','issuedAt','stateHash','browserHash','sessionHash','userId','sessionId','purpose','returnTo','callbackKind'))
    OR NOT (p ?& ARRAY['version','action','issuedAt','stateHash','browserHash','sessionHash','userId','sessionId'])
    OR jsonb_typeof(p->'issuedAt') <> 'number' OR (p->>'issuedAt') !~ '^[0-9]{13}$'
    OR abs(extract(epoch FROM now_at)*1000 - (p->>'issuedAt')::numeric) > 60000 THEN
    RAISE EXCEPTION 'NAVER_BOUNDARY_INVALID' USING ERRCODE='22023';
  END IF;
  operation:=p->>'action'; browser:=p->>'browserHash'; state:=p->>'stateHash'; binding:=p->>'sessionHash';
  IF operation IS NULL OR operation NOT IN ('begin','consume','status','cancel') OR browser !~ '^[a-f0-9]{64}$' OR state !~ '^[a-f0-9]{64}$' OR binding !~ '^[a-f0-9]{64}$'
    OR browser IS NULL OR state IS NULL OR binding IS NULL THEN RAISE EXCEPTION 'NAVER_BOUNDARY_INVALID' USING ERRCODE='22023'; END IF;
  actor := (p->>'userId')::uuid; session := (p->>'sessionId')::uuid;
  IF actor IS DISTINCT FROM auth.uid() OR (actor IS NULL) <> (session IS NULL)
    OR (actor IS NULL AND auth.role()<>'anon') OR (actor IS NOT NULL AND (auth.role()<>'authenticated' OR session::text IS DISTINCT FROM auth.jwt()->>'session_id'
       OR NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=session AND s.user_id=actor))) THEN
    RAISE EXCEPTION 'NAVER_CALLER_INVALID' USING ERRCODE='42501';
  END IF;
  -- Serialize all operations for the same signed browser binding across servers.
  PERFORM pg_advisory_xact_lock(hashtextextended('naver-boundary:' || browser, 0));
  IF operation='begin' THEN
    IF p->>'purpose' NOT IN ('sign_in','link') OR p->>'returnTo' NOT IN ('/mypage','/account-settings')
      OR p->>'purpose' IS NULL OR p->>'returnTo' IS NULL OR p ? 'callbackKind'
      OR ((p->>'purpose'='sign_in') <> (actor IS NULL)) THEN RAISE EXCEPTION 'NAVER_INTENT_INVALID' USING ERRCODE='22023'; END IF;
    IF EXISTS(SELECT 1 FROM private.naver_boundary_states WHERE state_hash=state) THEN RETURN jsonb_build_object('status','INVALID_OR_USED'); END IF;
    IF (SELECT count(*) FROM private.naver_boundary_states WHERE browser_hash=browser AND created_at>now_at-interval '5 minutes')>=64 THEN
      RETURN jsonb_build_object('status','LIMITED');
    END IF;
    UPDATE private.naver_boundary_states SET outcome='superseded', finished_at=now_at WHERE browser_hash=browser AND outcome='pending';
    INSERT INTO private.naver_boundary_states(state_hash,browser_hash,session_hash,user_id,session_id,purpose,return_path,created_at,expires_at)
      VALUES(state,browser,binding,actor,session,p->>'purpose',p->>'returnTo',now_at,now_at+interval '5 minutes');
    RETURN jsonb_build_object('status','PENDING_LOCAL_BOUNDARY_ONLY','expiresAt',now_at+interval '5 minutes');
  END IF;
  IF p ? 'purpose' OR p ? 'returnTo' OR (operation<>'consume' AND p ? 'callbackKind') THEN RAISE EXCEPTION 'NAVER_BOUNDARY_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO old FROM private.naver_boundary_states WHERE state_hash=state AND browser_hash=browser FOR UPDATE;
  IF NOT FOUND OR old.outcome<>'pending' THEN RETURN jsonb_build_object('status','INVALID_OR_USED'); END IF;
  IF old.user_id IS DISTINCT FROM actor OR old.session_id IS DISTINCT FROM session OR old.session_hash<>binding THEN
    UPDATE private.naver_boundary_states SET outcome='account_changed',finished_at=now_at WHERE state_hash=state;
    RETURN jsonb_build_object('status','INVALID_OR_USED');
  END IF;
  IF old.expires_at<=now_at THEN
    UPDATE private.naver_boundary_states SET outcome='expired',finished_at=now_at WHERE state_hash=state;
    RETURN jsonb_build_object('status','INVALID_OR_USED');
  END IF;
  IF operation='status' THEN RETURN jsonb_build_object('status','PENDING_LOCAL_BOUNDARY_ONLY','expiresAt',old.expires_at); END IF;
  IF operation='cancel' THEN
    UPDATE private.naver_boundary_states SET outcome='cancelled',finished_at=now_at WHERE state_hash=state;
    RETURN jsonb_build_object('status','CANCELLED');
  END IF;
  kind:=p->>'callbackKind';
  IF kind IS NULL OR kind NOT IN ('code','error','invalid') THEN RAISE EXCEPTION 'NAVER_BOUNDARY_INVALID' USING ERRCODE='22023'; END IF;
  UPDATE private.naver_boundary_states SET outcome=CASE kind WHEN 'code' THEN 'consumed' WHEN 'error' THEN 'rejected' ELSE 'invalid' END,finished_at=now_at WHERE state_hash=state;
  RETURN jsonb_build_object('status',CASE kind WHEN 'code' THEN 'CALLBACK_CONSUMED_NO_PROVIDER' WHEN 'error' THEN 'PROVIDER_REJECTED' ELSE 'INVALID_OR_USED' END,'purpose',old.purpose,'returnTo',old.return_path);
END;
$$;
REVOKE ALL ON FUNCTION public.naver_boundary_action(text,text) FROM PUBLIC, service_role;
GRANT EXECUTE ON FUNCTION public.naver_boundary_action(text,text) TO anon, authenticated;
