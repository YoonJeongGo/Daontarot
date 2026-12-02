-- Review and isolated verification required before any operational application.
-- Technical burst limits, not a subscription/quota/payment product policy.
BEGIN;
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.ai_runtime_limits (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  window_seconds integer NOT NULL DEFAULT 60 CHECK (window_seconds BETWEEN 1 AND 86400),
  max_requests integer NOT NULL DEFAULT 3 CHECK (max_requests BETWEEN 1 AND 1000)
);
INSERT INTO private.ai_runtime_limits(singleton) VALUES (true);
CREATE TABLE private.tarot_requests (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  failure_code text,
  reading_id uuid REFERENCES public.tarot_readings(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id,request_id)
);
CREATE INDEX tarot_requests_recent ON private.tarot_requests (user_id, created_at DESC);
ALTER TABLE private.ai_runtime_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.tarot_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ai_runtime_limits, private.tarot_requests FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.claim_tarot_request(p_request_id uuid,p_payload_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private
AS $$
DECLARE actor uuid := auth.uid(); request_row private.tarot_requests%ROWTYPE;
  limits private.ai_runtime_limits%ROWTYPE; saved public.tarot_readings%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
  IF p_request_id IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_request';
  END IF;
  -- All request IDs for one user share this transaction lock, including MCP.
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
  UPDATE private.tarot_requests SET status='failed',failure_code='request_expired',completed_at=clock_timestamp()
    WHERE user_id=actor AND status='running' AND created_at < clock_timestamp()-interval '5 minutes';
  SELECT * INTO request_row FROM private.tarot_requests WHERE user_id=actor AND request_id=p_request_id;
  IF FOUND THEN
    IF request_row.payload_hash <> p_payload_hash THEN RETURN jsonb_build_object('status','request_conflict'); END IF;
    IF request_row.status='completed' THEN
      SELECT * INTO saved FROM public.tarot_readings WHERE id=request_row.reading_id AND user_id=actor;
      IF NOT FOUND THEN RETURN jsonb_build_object('status','deleted'); END IF;
      RETURN jsonb_build_object('status','completed','reading',jsonb_build_object('id',saved.id,'interpretation',saved.interpretation,'createdAt',saved.created_at));
    END IF;
    RETURN jsonb_build_object('status',request_row.status);
  END IF;
  SELECT * INTO limits FROM private.ai_runtime_limits WHERE singleton;
  IF NOT FOUND OR NOT limits.enabled THEN RETURN jsonb_build_object('status','disabled'); END IF;
  IF EXISTS (SELECT 1 FROM private.tarot_requests WHERE user_id=actor AND status='running') THEN
    RETURN jsonb_build_object('status','running');
  END IF;
  IF (SELECT count(*) FROM private.tarot_requests WHERE user_id=actor
      AND created_at > clock_timestamp()-make_interval(secs=>limits.window_seconds)) >= limits.max_requests THEN
    RETURN jsonb_build_object('status','rate_limited');
  END IF;
  INSERT INTO private.tarot_requests(user_id,request_id,payload_hash) VALUES(actor,p_request_id,p_payload_hash);
  RETURN jsonb_build_object('status','claimed');
END;
$$;

CREATE FUNCTION public.complete_tarot_request(p_request_id uuid,p_payload_hash text,p_question text,p_cards jsonb,p_interpretation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private
AS $$
DECLARE actor uuid := auth.uid(); request_row private.tarot_requests%ROWTYPE;
  saved public.tarot_readings%ROWTYPE; card jsonb;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
  SELECT * INTO request_row FROM private.tarot_requests WHERE user_id=actor AND request_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR request_row.payload_hash IS DISTINCT FROM p_payload_hash THEN RAISE EXCEPTION 'request_mismatch'; END IF;
  IF request_row.status='completed' THEN
    SELECT * INTO saved FROM public.tarot_readings WHERE id=request_row.reading_id AND user_id=actor;
    IF NOT FOUND THEN RAISE EXCEPTION 'reading_deleted'; END IF;
    RETURN jsonb_build_object('id',saved.id,'interpretation',saved.interpretation,'createdAt',saved.created_at);
  END IF;
  IF request_row.status <> 'running' THEN RAISE EXCEPTION 'request_not_running'; END IF;
  IF request_row.created_at < clock_timestamp()-interval '5 minutes' THEN RAISE EXCEPTION 'request_expired'; END IF;
  IF p_question IS NULL OR length(btrim(p_question)) NOT BETWEEN 2 AND 1000
     OR p_interpretation IS NULL OR length(btrim(p_interpretation)) NOT BETWEEN 1 AND 20000
     OR jsonb_typeof(p_cards) IS DISTINCT FROM 'array' OR jsonb_array_length(p_cards) <> 3 THEN
    RAISE EXCEPTION 'invalid_reading';
  END IF;
  FOR card IN SELECT value FROM jsonb_array_elements(p_cards) LOOP
    IF jsonb_typeof(card->'position') IS DISTINCT FROM 'string' OR length(btrim(card->>'position')) NOT BETWEEN 1 AND 32
       OR jsonb_typeof(card->'name') IS DISTINCT FROM 'string' OR length(btrim(card->>'name')) NOT BETWEEN 1 AND 100
       OR jsonb_typeof(card->'meaning') IS DISTINCT FROM 'string' OR length(btrim(card->>'meaning')) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'invalid_cards';
    END IF;
  END LOOP;
  IF (SELECT count(DISTINCT value->>'position') FROM jsonb_array_elements(p_cards)) <> 3
     OR (SELECT count(DISTINCT value->>'name') FROM jsonb_array_elements(p_cards)) <> 3 THEN RAISE EXCEPTION 'invalid_cards'; END IF;
  INSERT INTO public.tarot_readings(user_id,question,cards,interpretation)
    VALUES(actor,btrim(p_question),p_cards,p_interpretation) RETURNING * INTO saved;
  UPDATE private.tarot_requests SET status='completed',reading_id=saved.id,completed_at=clock_timestamp()
    WHERE user_id=actor AND request_id=p_request_id;
  RETURN jsonb_build_object('id',saved.id,'interpretation',saved.interpretation,'createdAt',saved.created_at);
END;
$$;

CREATE FUNCTION public.fail_tarot_request(p_request_id uuid,p_payload_hash text,p_failure_code text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
  IF p_failure_code IS NULL OR p_failure_code NOT IN ('provider_busy','provider_unavailable','timeout','empty_result','save_failed') THEN
    RAISE EXCEPTION 'invalid_failure_code';
  END IF;
  UPDATE private.tarot_requests SET status='failed',failure_code=p_failure_code,completed_at=clock_timestamp()
    WHERE user_id=auth.uid() AND request_id=p_request_id AND payload_hash=p_payload_hash AND status='running';
END;
$$;

REVOKE ALL ON FUNCTION public.claim_tarot_request(uuid,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.complete_tarot_request(uuid,text,text,jsonb,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.fail_tarot_request(uuid,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.claim_tarot_request(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_tarot_request(uuid,text,text,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fail_tarot_request(uuid,text,text) TO authenticated;
COMMIT;
