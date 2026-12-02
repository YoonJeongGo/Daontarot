-- Optional manual address lines are private application data.
-- Existing rows, snapshots, request receipts, function identities and grants are preserved.
BEGIN;

CREATE OR REPLACE FUNCTION private.onboarding_validate(_draft jsonb, _complete boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  key text;
  normalized jsonb := '{}';
  value text;
  bound integer;
BEGIN
  IF _draft IS NULL OR jsonb_typeof(_draft) <> 'object' OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(_draft) k
    WHERE k NOT IN ('publicName','publicTitle','publicIntroduction','contactName','contactEmail',
                    'contactPhone','experience','field','method','hasConsultationOffice','address','addressDetail')
  ) THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  IF _draft->>'field' IS DISTINCT FROM 'tarot' OR _draft->>'method' IS DISTINCT FROM 'booking'
    THEN RAISE EXCEPTION 'ONBOARDING_UNSUPPORTED_SERVICE'; END IF;
  FOREACH key IN ARRAY ARRAY['publicName','publicTitle','publicIntroduction','contactName','contactEmail','contactPhone','experience'] LOOP
    IF _draft ? key AND jsonb_typeof(_draft->key) <> 'string' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    value := btrim(COALESCE(_draft->>key,''));
    bound := CASE key WHEN 'publicName' THEN 80 WHEN 'publicTitle' THEN 120 WHEN 'publicIntroduction' THEN 6000
      WHEN 'contactName' THEN 80 WHEN 'contactEmail' THEN 254 WHEN 'contactPhone' THEN 30 ELSE 4000 END;
    IF char_length(value) > bound THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    IF key = 'contactEmail' AND value <> '' AND value !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    IF key = 'contactPhone' AND value <> '' AND value !~ '^\+?[0-9 ()-]{7,30}$' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    IF _complete AND key IN ('publicName','publicTitle','publicIntroduction','contactName') AND value !~ '[^[:space:]]'
      THEN RAISE EXCEPTION 'ONBOARDING_INCOMPLETE'; END IF;
    normalized := normalized || jsonb_build_object(key,value);
  END LOOP;
  IF _complete AND normalized->>'contactEmail' = '' AND normalized->>'contactPhone' = ''
    THEN RAISE EXCEPTION 'ONBOARDING_INCOMPLETE'; END IF;

  -- Match the form contract: Unicode space separators at the edges, a single
  -- line without C0/C1 control characters, at most 200 Unicode code points.
  -- PostgreSQL JSONB also rejects NUL and unpaired surrogates during input.
  FOREACH key IN ARRAY ARRAY['address','addressDetail'] LOOP
    IF _draft ? key THEN
      IF jsonb_typeof(_draft->key) NOT IN ('string','null') THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
      value := _draft->>key;
      IF value ~ U&'[\0001-\001F\007F-\009F\2028\2029]' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
      value := btrim(value, U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000');
      IF char_length(value) > 200 THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
      normalized := normalized || jsonb_build_object(key, nullif(value,''));
    END IF;
  END LOOP;

  IF _draft ? 'hasConsultationOffice' THEN
    IF jsonb_typeof(_draft->'hasConsultationOffice') NOT IN ('boolean','null')
      THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    normalized := normalized || jsonb_build_object('hasConsultationOffice', _draft->'hasConsultationOffice');
  END IF;
  RETURN normalized || jsonb_build_object('field','tarot','method','booking');
END $$;

CREATE OR REPLACE FUNCTION public.onboarding_save_draft(_draft jsonb, _expected_revision integer, _request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  actor uuid;
  normalized jsonb;
  payload jsonb;
  cached jsonb;
  row private.counselor_applications;
  previous text;
  key text;
  response jsonb;
BEGIN
  actor := private.onboarding_user();
  normalized := private.onboarding_validate(_draft);
  IF _expected_revision IS NULL OR _expected_revision < 0 THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;

  -- Bind the receipt to the caller's original normalized request, not to data
  -- merged from the current row. A retry must still work after another save.
  payload := jsonb_build_array(normalized, _expected_revision);
  IF normalized ?| ARRAY['address','addressDetail'] THEN
    -- Receipts compare the full normalized input (including which keys were
    -- supplied) without duplicating private addresses in the request journal.
    payload := jsonb_build_array('address-v1', encode(sha256(convert_to(payload::text, 'UTF8')), 'hex'));
  END IF;
  cached := private.onboarding_cached(_request_id, 'draft', payload);
  IF cached IS NOT NULL THEN RETURN cached; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('daon:onboarding:owner:' || actor::text, 0));
  IF EXISTS(SELECT 1 FROM public.tarotists WHERE user_id = actor) THEN RAISE EXCEPTION 'ONBOARDING_ALREADY_COUNSELOR'; END IF;
  SELECT * INTO row FROM private.counselor_applications WHERE owner_id = actor FOR UPDATE;
  IF FOUND THEN
    IF row.revision <> _expected_revision THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
    IF row.status NOT IN ('draft','needs_information','rejected','withdrawn') THEN RAISE EXCEPTION 'ONBOARDING_TRANSITION'; END IF;
    previous := row.status;

    -- Merge omitted optional answers under the owner/row locks, after binding
    -- the original request. Explicit JSON null is stored and is never revived.
    FOREACH key IN ARRAY ARRAY['hasConsultationOffice','address','addressDetail'] LOOP
      IF NOT (normalized ? key) AND row.draft ? key THEN
        normalized := normalized || jsonb_build_object(key, row.draft->key);
      END IF;
    END LOOP;
    UPDATE private.counselor_applications
      SET draft = normalized, status = 'draft', revision = revision + 1, updated_at = now()
      WHERE id = row.id RETURNING * INTO row;
  ELSE
    IF _expected_revision <> 0 THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
    INSERT INTO private.counselor_applications(owner_id, draft) VALUES(actor, normalized) RETURNING * INTO row;
  END IF;
  INSERT INTO private.counselor_application_events(application_id,actor_id,actor_role,action,revision,previous_status,next_status)
    VALUES(row.id,actor,'applicant','draft_saved',row.revision,previous,'draft');
  response := private.onboarding_summary(row);
  IF row.draft ? 'hasConsultationOffice' THEN
    response := response || jsonb_build_object('hasConsultationOffice', row.draft->'hasConsultationOffice');
  END IF;
  RETURN private.onboarding_finish(_request_id, 'draft', payload, response);
END $$;

COMMIT;
