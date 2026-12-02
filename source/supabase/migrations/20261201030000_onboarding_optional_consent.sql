-- Optional applicant choices use explicitly published, purpose-specific policy revisions.
BEGIN;

CREATE OR REPLACE FUNCTION private.support_write_document(_document_id uuid,_kind text,_category text,_title text,_body text,_version text,
 _expected_revision integer,_request_id uuid,_purpose text,_action text,_sort_order integer,_legacy boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; payload jsonb; cached jsonb; result jsonb; op text;
BEGIN
 PERFORM private.support_require_admin();
 IF _kind IS NULL OR _kind NOT IN ('faq','notice','policy') OR _category IS NULL OR char_length(btrim(_category)) NOT BETWEEN 1 AND 60
 OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 160 OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 20000
 OR _version IS NULL OR char_length(btrim(_version)) NOT BETWEEN 1 AND 50 OR _expected_revision IS NULL OR _expected_revision<0
 OR _purpose IS NULL OR _purpose NOT IN ('general','booking','onboarding') OR _action IS NULL OR _action NOT IN ('none','booking','inquiry','onboarding')
 OR _sort_order IS NULL OR _sort_order NOT BETWEEN 0 AND 9999 OR _legacy IS NULL
 OR (_kind<>'faq' AND (_purpose<>'general' OR _action<>'none'))
 OR (_kind='policy' AND _category NOT IN ('terms','privacy','marketing','reviews','third_party','other','onboarding_message','onboarding_recording')) THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 payload:=jsonb_build_array(_document_id,_kind,btrim(_category),btrim(_title),btrim(_body),btrim(_version),_expected_revision);
 op:=CASE WHEN _legacy THEN 'document_save' ELSE 'document_save_v2' END;
 IF NOT _legacy THEN payload:=payload||jsonb_build_array(_purpose,_action,_sort_order); END IF;
 cached:=private.support_cached_request(_request_id,op,payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
 IF _document_id IS NULL THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
  INSERT INTO private.support_documents(kind,category) VALUES(_kind,btrim(_category)) RETURNING * INTO d;
 ELSE
  SELECT * INTO d FROM private.support_documents WHERE id=_document_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  IF d.revision<>_expected_revision OR d.kind<>_kind OR d.category<>btrim(_category) THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
  -- A legacy client edits content without silently discarding current metadata.
  IF _legacy THEN SELECT purpose,action,sort_order INTO _purpose,_action,_sort_order FROM private.support_document_revisions WHERE document_id=d.id AND revision=d.revision; END IF;
  UPDATE private.support_documents SET revision=revision+1,updated_at=now() WHERE id=d.id RETURNING * INTO d;
 END IF;
 INSERT INTO private.support_document_revisions(document_id,revision,title,body,version,actor_id,purpose,action,sort_order)
 VALUES(d.id,d.revision,btrim(_title),btrim(_body),btrim(_version),auth.uid(),_purpose,_action,_sort_order);
 INSERT INTO private.support_events(document_id,actor_id,action,revision) VALUES(d.id,auth.uid(),'document_saved',d.revision);
 result:=jsonb_build_object('documentId',d.id,'revision',d.revision);
 RETURN private.support_finish_request(_request_id,op,payload,result);
END $$;

CREATE TABLE private.onboarding_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES private.counselor_applications(id),
  purpose text NOT NULL CHECK (purpose IN ('onboarding_message','onboarding_recording')),
  document_id uuid NOT NULL,
  document_revision integer NOT NULL,
  decision text NOT NULL CHECK (decision IN ('agreed','declined','withdrawn')),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  FOREIGN KEY (document_id,document_revision) REFERENCES private.support_document_revisions(document_id,revision)
);
CREATE INDEX onboarding_consent_latest ON private.onboarding_consent_events(application_id,purpose,ordinal DESC);
ALTER TABLE private.onboarding_consent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.onboarding_consent_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.onboarding_consent_events_ordinal_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.onboarding_consent_rows(_application_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('items',COALESCE(jsonb_agg(jsonb_build_object(
    'purpose',p.purpose,'policy',current_doc.item,'last',previous.item) ORDER BY p.purpose),'[]'::jsonb))
  FROM (VALUES ('onboarding_message'),('onboarding_recording')) p(purpose)
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('documentId',d.id,'revision',r.revision,'version',r.version,'title',r.title,'body',r.body) AS item
    FROM private.support_documents d JOIN private.support_document_revisions r
      ON r.document_id=d.id AND r.revision=d.published_revision
    WHERE d.kind='policy' AND d.category=p.purpose AND d.audience='public'
  ) current_doc ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('id',e.id,'documentId',e.document_id,'revision',e.document_revision,
      'version',r.version,'decision',e.decision,'recordedAt',e.recorded_at) AS item
    FROM private.onboarding_consent_events e JOIN private.support_document_revisions r
      ON r.document_id=e.document_id AND r.revision=e.document_revision
    WHERE e.application_id=_application_id AND e.purpose=p.purpose ORDER BY e.ordinal DESC LIMIT 1
  ) previous ON true
  WHERE current_doc.item IS NOT NULL OR previous.item IS NOT NULL;
$$;
CREATE FUNCTION public.onboarding_public_consent_terms() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT private.onboarding_consent_rows(NULL);
$$;
CREATE FUNCTION public.onboarding_my_consent(_application_id uuid,_expected_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF private.onboarding_user() IS DISTINCT FROM _expected_actor_id OR NOT EXISTS(
    SELECT 1 FROM private.counselor_applications WHERE id=_application_id AND owner_id=_expected_actor_id
  ) THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  RETURN private.onboarding_consent_rows(_application_id);
END $$;
CREATE FUNCTION public.onboarding_choose_consent(_application_id uuid,_expected_actor_id uuid,_purpose text,
  _document_id uuid,_document_revision integer,_decision text,_previous_id uuid,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid:=private.onboarding_user(); previous private.onboarding_consent_events;
  payload jsonb;cached jsonb;entry_id uuid;
BEGIN
  IF actor IS DISTINCT FROM _expected_actor_id THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  IF _purpose IS NULL OR _purpose NOT IN ('onboarding_message','onboarding_recording') OR _document_id IS NULL
    OR _document_revision IS NULL OR _document_revision<1 OR _decision IS NULL OR _decision NOT IN ('agreed','declined','withdrawn')
    THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  payload:=jsonb_build_array(_application_id,_purpose,_document_id,_document_revision,_decision,_previous_id);
  cached:=private.onboarding_cached(_request_id,'consent_choice',payload);
  IF cached IS NOT NULL THEN RETURN cached; END IF;
  PERFORM 1 FROM private.counselor_applications WHERE id=_application_id AND owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  SELECT * INTO previous FROM private.onboarding_consent_events WHERE application_id=_application_id AND purpose=_purpose ORDER BY ordinal DESC LIMIT 1;
  IF previous.id IS DISTINCT FROM _previous_id THEN RAISE EXCEPTION 'ONBOARDING_CONSENT_CHANGED'; END IF;
  IF _decision='withdrawn' THEN
    IF previous.id IS NULL OR previous.decision<>'agreed' OR previous.document_id<>_document_id OR previous.document_revision<>_document_revision
      THEN RAISE EXCEPTION 'ONBOARDING_CONSENT_CHANGED'; END IF;
  ELSE
    PERFORM 1 FROM private.support_documents WHERE id=_document_id AND kind='policy' AND category=_purpose
      AND audience='public' AND published_revision=_document_revision FOR SHARE;
    IF NOT FOUND OR (previous.document_id=_document_id AND previous.document_revision=_document_revision AND previous.decision=_decision)
      THEN RAISE EXCEPTION 'ONBOARDING_CONSENT_CHANGED'; END IF;
  END IF;
  INSERT INTO private.onboarding_consent_events(application_id,purpose,document_id,document_revision,decision,actor_id)
    VALUES(_application_id,_purpose,_document_id,_document_revision,_decision,actor) RETURNING id INTO entry_id;
  RETURN private.onboarding_finish(_request_id,'consent_choice',payload,jsonb_build_object('eventId',entry_id));
END $$;
REVOKE ALL ON FUNCTION private.onboarding_consent_rows(uuid),public.onboarding_public_consent_terms(),
  public.onboarding_my_consent(uuid,uuid),public.onboarding_choose_consent(uuid,uuid,text,uuid,integer,text,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.onboarding_public_consent_terms() TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.onboarding_my_consent(uuid,uuid),public.onboarding_choose_consent(uuid,uuid,text,uuid,integer,text,uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
