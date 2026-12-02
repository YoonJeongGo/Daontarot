-- Local/isolated verification first. No retention period is imposed here.
BEGIN;
CREATE OR REPLACE FUNCTION public.list_own_tarot_history(
  p_before_time timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL,
  p_snapshot timestamptz DEFAULT NULL, p_limit integer DEFAULT 10
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid:=auth.uid(); cutoff timestamptz:=coalesce(p_snapshot,clock_timestamp());
  items jsonb; total bigint;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 30 OR
     (p_before_time IS NULL) <> (p_before_id IS NULL) OR cutoff>clock_timestamp()+interval '1 second' THEN
    RAISE EXCEPTION 'invalid_cursor';
  END IF;
  SELECT count(*) INTO total FROM public.tarot_readings WHERE user_id=actor AND created_at<=cutoff;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id DESC),'[]'::jsonb) INTO items
  FROM (SELECT id,question,cards,interpretation,created_at FROM public.tarot_readings
    WHERE user_id=actor AND created_at<=cutoff
    AND (p_before_time IS NULL OR (created_at,id)<(p_before_time,p_before_id))
    ORDER BY created_at DESC,id DESC LIMIT p_limit+1) r;
  RETURN jsonb_build_object('items',items,'total',total,'snapshot',cutoff);
END $$;

CREATE OR REPLACE FUNCTION public.delete_own_tarot_reading(p_reading_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,private AS $$
DECLARE actor uuid:=auth.uid(); removed uuid;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
  IF p_reading_id IS NULL THEN RAISE EXCEPTION 'invalid_reading_id'; END IF;
  -- Same user lock as claim, then request-row lock as completion, then reading.
  -- The minimal request ledger remains; its FK becomes NULL on deletion.
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,0));
  PERFORM 1 FROM private.tarot_requests
    WHERE user_id=actor AND reading_id=p_reading_id ORDER BY request_id FOR UPDATE;
  DELETE FROM public.tarot_readings WHERE id=p_reading_id AND user_id=actor RETURNING id INTO removed;
  -- A missing/foreign identifier has the same result and reveals no ownership.
  RETURN jsonb_build_object('id',p_reading_id,'deleted',removed IS NOT NULL);
END $$;
REVOKE ALL ON FUNCTION public.list_own_tarot_history(timestamptz,uuid,timestamptz,integer),
  public.delete_own_tarot_reading(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.list_own_tarot_history(timestamptz,uuid,timestamptz,integer),
  public.delete_own_tarot_reading(uuid) TO authenticated;
REVOKE DELETE ON public.tarot_readings FROM authenticated;
CREATE INDEX IF NOT EXISTS tarot_history_owner_cursor ON public.tarot_readings(user_id,created_at DESC,id DESC);
COMMIT;
