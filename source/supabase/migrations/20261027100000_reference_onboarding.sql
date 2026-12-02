-- Private counselor application/review. Approval explicitly creates an inactive
-- counselor profile linked to the authenticated applicant; submission grants no
-- authority. No activation, contract, external message, account merge or payment.
BEGIN;
CREATE TABLE private.counselor_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL UNIQUE REFERENCES auth.users(id),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','under_review','needs_information','approved','rejected','withdrawn')),
  draft jsonb NOT NULL, submitted_snapshot jsonb, submitted_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  counselor_id uuid UNIQUE REFERENCES public.tarotists(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK((status='approved')=(counselor_id IS NOT NULL))
);
CREATE INDEX ON private.counselor_applications(status,updated_at DESC,id);
CREATE TABLE private.counselor_application_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES private.counselor_applications(id),
  actor_id uuid NOT NULL REFERENCES auth.users(id), actor_role text NOT NULL CHECK(actor_role IN ('applicant','admin')),
  action text NOT NULL CHECK(action IN ('draft_saved','submitted','withdrawn','under_review','needs_information','approved','rejected')),
  revision integer NOT NULL, previous_status text, next_status text NOT NULL,
  note text NOT NULL DEFAULT '' CHECK(char_length(note)<=2000), snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.counselor_application_events(application_id,id);
CREATE TABLE private.counselor_application_requests (
  actor_id uuid NOT NULL REFERENCES auth.users(id), request_id uuid NOT NULL,
  operation text NOT NULL,payload jsonb NOT NULL,response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE private.counselor_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_application_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.counselor_application_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.counselor_applications,private.counselor_application_events,private.counselor_application_requests FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.counselor_application_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.onboarding_user(_admin boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ONBOARDING_AUTH_REQUIRED'; END IF;
  IF _admin AND NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'ONBOARDING_FORBIDDEN'; END IF;
  RETURN auth.uid();
END $$;
CREATE FUNCTION private.onboarding_cached(_request_id uuid,_operation text,_payload jsonb) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE row private.counselor_application_requests;
BEGIN
  PERFORM private.onboarding_user();
  IF _request_id IS NULL THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:onboarding:request:'||auth.uid()::text||':'||_request_id::text,0));
  SELECT * INTO row FROM private.counselor_application_requests WHERE actor_id=auth.uid() AND request_id=_request_id;
  IF FOUND THEN
    IF row.operation<>_operation OR row.payload IS DISTINCT FROM _payload THEN RAISE EXCEPTION 'ONBOARDING_REQUEST_CONFLICT'; END IF;
    RETURN row.response;
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION private.onboarding_finish(_request_id uuid,_operation text,_payload jsonb,_response jsonb) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO private.counselor_application_requests(actor_id,request_id,operation,payload,response) VALUES(auth.uid(),_request_id,_operation,_payload,_response);
  RETURN _response;
END $$;
CREATE FUNCTION private.onboarding_validate(_draft jsonb,_complete boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE key text; normalized jsonb:='{}'; value text; bound integer;
BEGIN
  IF _draft IS NULL OR jsonb_typeof(_draft)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_draft) k
    WHERE k NOT IN ('publicName','publicTitle','publicIntroduction','contactName','contactEmail','contactPhone','experience','field','method'))
    THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  IF _draft->>'field' IS DISTINCT FROM 'tarot' OR _draft->>'method' IS DISTINCT FROM 'booking' THEN RAISE EXCEPTION 'ONBOARDING_UNSUPPORTED_SERVICE'; END IF;
  FOREACH key IN ARRAY ARRAY['publicName','publicTitle','publicIntroduction','contactName','contactEmail','contactPhone','experience'] LOOP
    IF _draft ? key AND jsonb_typeof(_draft->key)<>'string' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    value:=btrim(COALESCE(_draft->>key,''));
    bound:=CASE key WHEN 'publicName' THEN 80 WHEN 'publicTitle' THEN 120 WHEN 'publicIntroduction' THEN 6000
      WHEN 'contactName' THEN 80 WHEN 'contactEmail' THEN 254 WHEN 'contactPhone' THEN 30 ELSE 4000 END;
    IF char_length(value)>bound THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    IF key='contactEmail' AND value<>'' AND value !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    IF key='contactPhone' AND value<>'' AND value !~ '^\+?[0-9 ()-]{7,30}$' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
    IF _complete AND key IN ('publicName','publicTitle','publicIntroduction','contactName') AND value !~ '[^[:space:]]' THEN RAISE EXCEPTION 'ONBOARDING_INCOMPLETE'; END IF;
    normalized:=normalized||jsonb_build_object(key,value);
  END LOOP;
  IF _complete AND normalized->>'contactEmail'='' AND normalized->>'contactPhone'='' THEN RAISE EXCEPTION 'ONBOARDING_INCOMPLETE'; END IF;
  RETURN normalized||jsonb_build_object('field','tarot','method','booking');
END $$;
CREATE FUNCTION private.onboarding_summary(_row private.counselor_applications) RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('id',_row.id,'publicName',CASE WHEN _row.owner_id=auth.uid() THEN _row.draft->>'publicName' ELSE _row.submitted_snapshot->>'publicName' END,'status',_row.status,'revision',_row.revision,
    'submittedAt',_row.submitted_at,'createdAt',_row.created_at,'updatedAt',_row.updated_at,
    'counselorId',_row.counselor_id,'profileActive',CASE WHEN _row.counselor_id IS NULL THEN false ELSE
      COALESCE((SELECT is_active FROM public.tarotists WHERE id=_row.counselor_id),false) END,
    'contractExecuted',false,'externalMessageSent',false);
$$;
CREATE FUNCTION public.onboarding_get_application(_application_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; row private.counselor_applications; events jsonb; existing jsonb;
BEGIN
  actor:=private.onboarding_user();
  IF _application_id IS NULL THEN
    SELECT * INTO row FROM private.counselor_applications WHERE owner_id=actor;
  ELSE
    SELECT * INTO row FROM private.counselor_applications WHERE id=_application_id AND (owner_id=actor OR (private.has_role(actor,'admin') AND submitted_at IS NOT NULL));
    IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name,'active',is_active) ORDER BY id),'[]'::jsonb) INTO existing
    FROM public.tarotists WHERE user_id=actor;
  IF row.id IS NULL THEN RETURN jsonb_build_object('application',NULL,'events','[]'::jsonb,'existingCounselors',existing); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'action',e.action,'actorRole',e.actor_role,'revision',e.revision,
    'previousStatus',e.previous_status,'nextStatus',e.next_status,'note',e.note,'createdAt',e.created_at) ORDER BY e.id),'[]'::jsonb)
    INTO events FROM private.counselor_application_events e WHERE application_id=row.id;
  RETURN jsonb_build_object('application',private.onboarding_summary(row)||jsonb_build_object('draft',CASE WHEN row.owner_id=actor THEN row.draft ELSE row.submitted_snapshot END,'submittedSnapshot',row.submitted_snapshot),
    'events',events,'existingCounselors',existing);
END $$;
CREATE FUNCTION public.onboarding_save_draft(_draft jsonb,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; normalized jsonb; payload jsonb; cached jsonb; row private.counselor_applications; previous text;
BEGIN
  actor:=private.onboarding_user(); normalized:=private.onboarding_validate(_draft);
  IF _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  payload:=jsonb_build_array(normalized,_expected_revision);cached:=private.onboarding_cached(_request_id,'draft',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:onboarding:owner:'||actor::text,0));
  IF EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor) THEN RAISE EXCEPTION 'ONBOARDING_ALREADY_COUNSELOR'; END IF;
  SELECT * INTO row FROM private.counselor_applications WHERE owner_id=actor FOR UPDATE;
  IF FOUND THEN
    IF row.revision<>_expected_revision THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
    IF row.status NOT IN ('draft','needs_information','rejected','withdrawn') THEN RAISE EXCEPTION 'ONBOARDING_TRANSITION'; END IF;
    previous:=row.status;
    UPDATE private.counselor_applications SET draft=normalized,status='draft',revision=revision+1,updated_at=now() WHERE id=row.id RETURNING * INTO row;
  ELSE
    IF _expected_revision<>0 THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
    INSERT INTO private.counselor_applications(owner_id,draft) VALUES(actor,normalized) RETURNING * INTO row;
  END IF;
  INSERT INTO private.counselor_application_events(application_id,actor_id,actor_role,action,revision,previous_status,next_status)
    VALUES(row.id,actor,'applicant','draft_saved',row.revision,previous,'draft');
  RETURN private.onboarding_finish(_request_id,'draft',payload,private.onboarding_summary(row));
END $$;
CREATE FUNCTION public.onboarding_submit(_application_id uuid,_expected_revision integer,_confirmed boolean,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; row private.counselor_applications; snapshot jsonb; previous text;
BEGIN
  actor:=private.onboarding_user();
  IF _confirmed IS DISTINCT FROM true OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'ONBOARDING_CONFIRM_REQUIRED'; END IF;
  payload:=jsonb_build_array(_application_id,_expected_revision,_confirmed);cached:=private.onboarding_cached(_request_id,'submit',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
  SELECT * INTO row FROM private.counselor_applications WHERE id=_application_id AND owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  IF row.revision<>_expected_revision THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
  IF row.status<>'draft' THEN RAISE EXCEPTION 'ONBOARDING_TRANSITION'; END IF;
  IF EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor) THEN RAISE EXCEPTION 'ONBOARDING_ALREADY_COUNSELOR'; END IF;
  IF (SELECT count(*) FROM private.counselor_application_events WHERE application_id=row.id AND action='submitted' AND created_at>now()-interval '24 hours')>=5
    THEN RAISE EXCEPTION 'ONBOARDING_RATE_LIMIT'; END IF;
  snapshot:=private.onboarding_validate(row.draft,true);previous:=row.status;
  UPDATE private.counselor_applications SET submitted_snapshot=snapshot,submitted_at=now(),status='submitted',revision=revision+1,updated_at=now()
    WHERE id=row.id RETURNING * INTO row;
  INSERT INTO private.counselor_application_events(application_id,actor_id,actor_role,action,revision,previous_status,next_status,note,snapshot)
    VALUES(row.id,actor,'applicant','submitted',row.revision,previous,'submitted','본인이 심사용 비공개 연락처와 공개 프로필의 분리 및 제출을 확인함',snapshot);
  RETURN private.onboarding_finish(_request_id,'submit',payload,private.onboarding_summary(row));
END $$;
CREATE FUNCTION public.onboarding_withdraw(_application_id uuid,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; row private.counselor_applications; previous text;
BEGIN
  actor:=private.onboarding_user();
  IF _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  payload:=jsonb_build_array(_application_id,_expected_revision);cached:=private.onboarding_cached(_request_id,'withdraw',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
  SELECT * INTO row FROM private.counselor_applications WHERE id=_application_id AND owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  IF row.revision<>_expected_revision THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
  IF row.status IN ('approved','withdrawn') THEN RAISE EXCEPTION 'ONBOARDING_TRANSITION'; END IF;
  previous:=row.status;
  UPDATE private.counselor_applications SET status='withdrawn',revision=revision+1,updated_at=now() WHERE id=row.id RETURNING * INTO row;
  INSERT INTO private.counselor_application_events(application_id,actor_id,actor_role,action,revision,previous_status,next_status)
    VALUES(row.id,actor,'applicant','withdrawn',row.revision,previous,'withdrawn');
  RETURN private.onboarding_finish(_request_id,'withdraw',payload,private.onboarding_summary(row));
END $$;
CREATE FUNCTION public.onboarding_admin_list(_status text DEFAULT 'all',_query text DEFAULT '',_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result jsonb; total integer;
BEGIN
  PERFORM private.onboarding_user(true);
  IF _status IS NULL OR _status NOT IN ('all','draft','submitted','under_review','needs_information','approved','rejected','withdrawn')
    OR _query IS NULL OR char_length(_query)>80 OR _page IS NULL OR _page NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  -- Unsubmitted private drafts are not an admin review queue. A submitted
  -- application returned for editing remains visible with its review history.
  SELECT count(*) INTO total FROM private.counselor_applications a WHERE a.submitted_at IS NOT NULL
    AND (_status='all' OR a.status=_status) AND position(lower(btrim(_query)) in lower(a.submitted_snapshot->>'publicName'))>0;
  SELECT COALESCE(jsonb_agg(private.onboarding_summary(a) ORDER BY a.updated_at DESC,a.id),'[]'::jsonb) INTO result
    FROM (SELECT * FROM private.counselor_applications a WHERE a.submitted_at IS NOT NULL
      AND (_status='all' OR a.status=_status) AND position(lower(btrim(_query)) in lower(a.submitted_snapshot->>'publicName'))>0
      ORDER BY a.updated_at DESC,a.id LIMIT 20 OFFSET ((_page-1)*20)) a;
  RETURN jsonb_build_object('items',result,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.onboarding_review(_application_id uuid,_status text,_note text,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; row private.counselor_applications; previous text;
BEGIN
  actor:=private.onboarding_user(true);
  IF _status IS NULL OR _status NOT IN ('under_review','needs_information','rejected') OR _note IS NULL
    OR char_length(btrim(_note)) NOT BETWEEN 1 AND 2000 OR btrim(_note) !~ '[^[:space:]]'
    OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  payload:=jsonb_build_array(_application_id,_status,btrim(_note),_expected_revision);cached:=private.onboarding_cached(_request_id,'review',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
  SELECT * INTO row FROM private.counselor_applications WHERE id=_application_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  IF row.revision<>_expected_revision THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
  IF row.status NOT IN ('submitted','under_review','needs_information') THEN RAISE EXCEPTION 'ONBOARDING_TRANSITION'; END IF;
  previous:=row.status;
  UPDATE private.counselor_applications SET status=_status,revision=revision+1,updated_at=now() WHERE id=row.id RETURNING * INTO row;
  INSERT INTO private.counselor_application_events(application_id,actor_id,actor_role,action,revision,previous_status,next_status,note)
    VALUES(row.id,actor,'admin',_status,row.revision,previous,_status,btrim(_note));
  RETURN private.onboarding_finish(_request_id,'review',payload,private.onboarding_summary(row));
END $$;
CREATE FUNCTION public.onboarding_approve(_application_id uuid,_expected_revision integer,_price_30min integer,
  _confirmed_profile boolean,_note text,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; row private.counselor_applications; previous text; counselor uuid; applicant uuid;
BEGIN
  actor:=private.onboarding_user(true);
  IF _confirmed_profile IS DISTINCT FROM true THEN RAISE EXCEPTION 'ONBOARDING_CONFIRM_REQUIRED'; END IF;
  IF _price_30min IS NULL OR _price_30min NOT BETWEEN 1 AND 100000000 OR _expected_revision IS NULL OR _expected_revision<1
    OR _note IS NULL OR char_length(btrim(_note)) NOT BETWEEN 1 AND 2000 OR btrim(_note) !~ '[^[:space:]]' THEN RAISE EXCEPTION 'ONBOARDING_INVALID'; END IF;
  payload:=jsonb_build_array(_application_id,_expected_revision,_price_30min,_confirmed_profile,btrim(_note));
  cached:=private.onboarding_cached(_request_id,'approve',payload);IF cached IS NOT NULL THEN RETURN cached;END IF;
  SELECT owner_id INTO applicant FROM private.counselor_applications WHERE id=_application_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  -- Same owner-lock -> application-row order as draft saves, avoiding a reverse
  -- lock-order deadlock when a stale owner tab submits an edit during approval.
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:onboarding:owner:'||applicant::text,0));
  SELECT * INTO row FROM private.counselor_applications WHERE id=_application_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ONBOARDING_NOT_FOUND'; END IF;
  IF row.revision<>_expected_revision THEN RAISE EXCEPTION 'ONBOARDING_CONFLICT'; END IF;
  IF row.status NOT IN ('submitted','under_review') OR row.submitted_snapshot IS NULL THEN RAISE EXCEPTION 'ONBOARDING_TRANSITION'; END IF;
  IF EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=row.owner_id) THEN RAISE EXCEPTION 'ONBOARDING_ALREADY_COUNSELOR'; END IF;
  PERFORM private.onboarding_validate(row.submitted_snapshot,true);
  INSERT INTO public.tarotists(slug,name,title,specialty,years,rating,reviews_count,price_30min,bio,is_active,user_id)
    VALUES('applicant-'||row.id::text,row.submitted_snapshot->>'publicName',row.submitted_snapshot->>'publicTitle',
      '타로',0,0,0,_price_30min,row.submitted_snapshot->>'publicIntroduction',false,row.owner_id) RETURNING id INTO counselor;
  INSERT INTO private.catalog_profiles(counselor_id,introduction,updated_by)
    VALUES(counselor,row.submitted_snapshot->>'publicIntroduction',actor);
  previous:=row.status;
  UPDATE private.counselor_applications SET status='approved',counselor_id=counselor,revision=revision+1,updated_at=now() WHERE id=row.id RETURNING * INTO row;
  INSERT INTO private.counselor_application_events(application_id,actor_id,actor_role,action,revision,previous_status,next_status,note)
    VALUES(row.id,actor,'admin','approved',row.revision,previous,'approved',btrim(_note));
  RETURN private.onboarding_finish(_request_id,'approve',payload,private.onboarding_summary(row));
END $$;

REVOKE ALL ON FUNCTION private.onboarding_user(boolean),private.onboarding_cached(uuid,text,jsonb),
  private.onboarding_finish(uuid,text,jsonb,jsonb),private.onboarding_validate(jsonb,boolean),private.onboarding_summary(private.counselor_applications)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.onboarding_get_application(uuid),public.onboarding_save_draft(jsonb,integer,uuid),
  public.onboarding_submit(uuid,integer,boolean,uuid),public.onboarding_withdraw(uuid,integer,uuid),
  public.onboarding_admin_list(text,text,integer),public.onboarding_review(uuid,text,text,integer,uuid),
  public.onboarding_approve(uuid,integer,integer,boolean,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.onboarding_get_application(uuid),public.onboarding_save_draft(jsonb,integer,uuid),
  public.onboarding_submit(uuid,integer,boolean,uuid),public.onboarding_withdraw(uuid,integer,uuid),
  public.onboarding_admin_list(text,text,integer),public.onboarding_review(uuid,text,text,integer,uuid),
  public.onboarding_approve(uuid,integer,integer,boolean,text,uuid) TO authenticated;
COMMIT;
