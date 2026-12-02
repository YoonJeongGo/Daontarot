-- Member settings and non-destructive withdrawal review. Existing notification
-- preferences, RLS and transaction records are preserved. No Auth user deletion,
-- session revocation, retention deadline or external notification is performed.
BEGIN;

CREATE TABLE private.member_preference_versions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);
CREATE TABLE private.member_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN
    ('requested','reviewing','needs_information','policy_hold','rejected','withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX member_one_active_withdrawal ON private.member_withdrawals(owner_id)
  WHERE status NOT IN ('rejected','withdrawn');
CREATE INDEX ON private.member_withdrawals(status, updated_at DESC, id);
CREATE TABLE private.member_withdrawal_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  withdrawal_id uuid NOT NULL REFERENCES private.member_withdrawals(id),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  actor_role text NOT NULL CHECK (actor_role IN ('owner','admin')),
  action text NOT NULL CHECK (action IN ('requested','supplemented','withdrawn','reviewed')),
  previous_status text,
  next_status text NOT NULL,
  note text NOT NULL CHECK (char_length(btrim(note)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.member_withdrawal_events(withdrawal_id,id);
CREATE TABLE private.member_requests (
  actor_id uuid NOT NULL REFERENCES auth.users(id), request_id uuid NOT NULL,
  operation text NOT NULL, payload jsonb NOT NULL, response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE private.member_preference_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_withdrawal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.member_preference_versions,private.member_withdrawals,
  private.member_withdrawal_events,private.member_requests FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.member_withdrawal_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.member_require_user() RETURNS uuid LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'MEMBER_AUTH_REQUIRED'; END IF;
  RETURN auth.uid();
END $$;
CREATE FUNCTION private.member_require_admin() RETURNS uuid LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM private.member_require_user();
  IF NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'MEMBER_FORBIDDEN'; END IF;
  RETURN auth.uid();
END $$;
CREATE FUNCTION private.member_cached_request(_request_id uuid,_operation text,_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r private.member_requests;
BEGIN
  PERFORM private.member_require_user();
  IF _request_id IS NULL THEN RAISE EXCEPTION 'MEMBER_INVALID'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:member:request:'||auth.uid()::text||':'||_request_id::text,0));
  SELECT * INTO r FROM private.member_requests WHERE actor_id=auth.uid() AND request_id=_request_id;
  IF FOUND THEN
    IF r.operation<>_operation OR r.payload IS DISTINCT FROM _payload THEN RAISE EXCEPTION 'MEMBER_REQUEST_CONFLICT'; END IF;
    RETURN r.response;
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION private.member_finish_request(_request_id uuid,_operation text,_payload jsonb,_response jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO private.member_requests(actor_id,request_id,operation,payload,response)
    VALUES(auth.uid(),_request_id,_operation,_payload,_response);
  RETURN _response;
END $$;

-- Track legacy direct writes too, without changing existing preference columns
-- or their RLS. No browser can provide or reset the private revision.
CREATE FUNCTION private.member_preference_revision() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO private.member_preference_versions(user_id,revision) VALUES(NEW.user_id,1)
    ON CONFLICT(user_id) DO UPDATE SET revision=private.member_preference_versions.revision+1;
  RETURN NEW;
END $$;
CREATE TRIGGER member_preferences_revision AFTER INSERT OR UPDATE ON public.user_preferences
  FOR EACH ROW EXECUTE FUNCTION private.member_preference_revision();

CREATE FUNCTION public.member_get_preferences() RETURNS jsonb LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; p public.user_preferences; rev integer;
BEGIN
  actor:=private.member_require_user();
  SELECT * INTO p FROM public.user_preferences WHERE user_id=actor;
  SELECT revision INTO rev FROM private.member_preference_versions WHERE user_id=actor;
  RETURN jsonb_build_object('bookingEmail',COALESCE(p.booking_email_enabled,true),
    'readingEmail',COALESCE(p.reading_email_enabled,true),'marketingEmail',COALESCE(p.marketing_email_enabled,false),
    'revision',COALESCE(rev,0),'deliveryVerified',false);
END $$;
CREATE FUNCTION public.member_save_preferences(_booking_email boolean,_reading_email boolean,
  _marketing_email boolean,_expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; current_revision integer; inserted_id uuid;
BEGIN
  actor:=private.member_require_user();
  IF _booking_email IS NULL OR _reading_email IS NULL OR _marketing_email IS NULL
    OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'MEMBER_INVALID'; END IF;
  payload:=jsonb_build_array(_booking_email,_reading_email,_marketing_email,_expected_revision);
  cached:=private.member_cached_request(_request_id,'preferences',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:member:preferences:'||actor::text,0));
  -- Materialize a missing default row first. If a legacy INSERT wins the unique
  -- key race this statement waits, returns no id, and its revision is checked
  -- below. We never use ON CONFLICT UPDATE before the expected revision check.
  INSERT INTO public.user_preferences(user_id) VALUES(actor) ON CONFLICT(user_id) DO NOTHING
    RETURNING id INTO inserted_id;
  -- A direct legacy UPDATE holds this row lock before the revision trigger;
  -- locking it first makes the expected revision check include that write.
  PERFORM 1 FROM public.user_preferences WHERE user_id=actor FOR UPDATE;
  SELECT revision INTO current_revision FROM private.member_preference_versions WHERE user_id=actor;
  IF inserted_id IS NOT NULL AND _expected_revision=0 AND current_revision=1 THEN current_revision:=0; END IF;
  IF COALESCE(current_revision,0)<>_expected_revision THEN RAISE EXCEPTION 'MEMBER_CONFLICT'; END IF;
  INSERT INTO public.user_preferences(user_id,booking_email_enabled,reading_email_enabled,marketing_email_enabled)
    VALUES(actor,_booking_email,_reading_email,_marketing_email)
    ON CONFLICT(user_id) DO UPDATE SET booking_email_enabled=EXCLUDED.booking_email_enabled,
      reading_email_enabled=EXCLUDED.reading_email_enabled,marketing_email_enabled=EXCLUDED.marketing_email_enabled;
  RETURN private.member_finish_request(_request_id,'preferences',payload,public.member_get_preferences());
END $$;

CREATE FUNCTION private.member_withdrawal_json(_row private.member_withdrawals) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('id',_row.id,'reason',_row.reason,'status',_row.status,
    'revision',_row.revision,'createdAt',_row.created_at,'updatedAt',_row.updated_at,
    'deletionExecuted',false,'sessionRestrictionExecuted',false,'retentionPolicyStatus','unconfigured');
$$;
CREATE FUNCTION public.member_list_withdrawals(_admin boolean DEFAULT false,_status text DEFAULT 'all',_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; result jsonb; total integer;
BEGIN
  actor:=private.member_require_user();
  IF _admin THEN PERFORM private.member_require_admin(); END IF;
  IF _admin IS NULL OR _page IS NULL OR _page<1 OR _page>100000 OR _status IS NULL OR _status NOT IN
    ('all','requested','reviewing','needs_information','policy_hold','rejected','withdrawn') THEN RAISE EXCEPTION 'MEMBER_INVALID'; END IF;
  SELECT count(*) INTO total FROM private.member_withdrawals w WHERE (_admin OR w.owner_id=actor) AND (_status='all' OR w.status=_status);
  SELECT COALESCE(jsonb_agg(private.member_withdrawal_json(w) ORDER BY w.updated_at DESC,w.id),'[]'::jsonb) INTO result
    FROM (SELECT * FROM private.member_withdrawals w WHERE (_admin OR w.owner_id=actor) AND (_status='all' OR w.status=_status)
      ORDER BY w.updated_at DESC,w.id LIMIT 20 OFFSET ((_page-1)*20)) w;
  RETURN jsonb_build_object('items',result,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.member_get_withdrawal(_withdrawal_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; w private.member_withdrawals; events jsonb; admin boolean;
BEGIN
  actor:=private.member_require_user(); admin:=private.has_role(actor,'admin');
  SELECT * INTO w FROM private.member_withdrawals WHERE id=_withdrawal_id AND (owner_id=actor OR admin);
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'actorRole',e.actor_role,'action',e.action,
    'previousStatus',e.previous_status,'nextStatus',e.next_status,'note',e.note,'createdAt',e.created_at) ORDER BY e.id),'[]'::jsonb)
    INTO events FROM private.member_withdrawal_events e WHERE withdrawal_id=w.id;
  RETURN jsonb_build_object('request',private.member_withdrawal_json(w),'events',events,
    'isOwner',w.owner_id=actor,'canReview',admin,
    'disposition',jsonb_build_object('profile','not_executed','transactions','not_executed',
      'readings','not_executed','messages','not_executed','authAccount','not_executed'));
END $$;
CREATE FUNCTION public.member_request_withdrawal(_reason text,_confirmed boolean,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; w private.member_withdrawals;
BEGIN
  actor:=private.member_require_user();
  IF _confirmed IS DISTINCT FROM true OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 2000
    OR btrim(_reason) !~ '[^[:space:]]' THEN RAISE EXCEPTION 'MEMBER_INVALID'; END IF;
  payload:=jsonb_build_array(btrim(_reason),_confirmed);
  cached:=private.member_cached_request(_request_id,'withdrawal_request',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:member:withdrawal:'||actor::text,0));
  IF EXISTS(SELECT 1 FROM private.member_withdrawals WHERE owner_id=actor AND status NOT IN ('rejected','withdrawn'))
    THEN RAISE EXCEPTION 'MEMBER_ACTIVE_REQUEST'; END IF;
  IF (SELECT count(*) FROM private.member_withdrawals WHERE owner_id=actor AND created_at>now()-interval '24 hours')>=3
    THEN RAISE EXCEPTION 'MEMBER_RATE_LIMIT'; END IF;
  INSERT INTO private.member_withdrawals(owner_id,reason) VALUES(actor,btrim(_reason)) RETURNING * INTO w;
  INSERT INTO private.member_withdrawal_events(withdrawal_id,actor_id,actor_role,action,next_status,note)
    VALUES(w.id,actor,'owner','requested','requested',w.reason);
  RETURN private.member_finish_request(_request_id,'withdrawal_request',payload,private.member_withdrawal_json(w));
END $$;
CREATE FUNCTION public.member_update_withdrawal(_withdrawal_id uuid,_action text,_note text,
  _expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; w private.member_withdrawals; next_status text;
BEGIN
  actor:=private.member_require_user();
  IF _action IS NULL OR _action NOT IN ('supplement','withdraw') OR _note IS NULL
    OR char_length(btrim(_note)) NOT BETWEEN 1 AND 2000 OR btrim(_note) !~ '[^[:space:]]'
    OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'MEMBER_INVALID'; END IF;
  payload:=jsonb_build_array(_withdrawal_id,_action,btrim(_note),_expected_revision);
  cached:=private.member_cached_request(_request_id,'withdrawal_update',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  SELECT * INTO w FROM private.member_withdrawals WHERE id=_withdrawal_id AND owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
  IF w.revision<>_expected_revision THEN RAISE EXCEPTION 'MEMBER_CONFLICT'; END IF;
  IF w.status IN ('withdrawn','rejected') OR (_action='supplement' AND w.status<>'needs_information')
    THEN RAISE EXCEPTION 'MEMBER_TRANSITION'; END IF;
  next_status:=CASE WHEN _action='withdraw' THEN 'withdrawn' ELSE 'requested' END;
  INSERT INTO private.member_withdrawal_events(withdrawal_id,actor_id,actor_role,action,previous_status,next_status,note)
    VALUES(w.id,actor,'owner',CASE WHEN _action='withdraw' THEN 'withdrawn' ELSE 'supplemented' END,w.status,next_status,btrim(_note));
  UPDATE private.member_withdrawals SET status=next_status,revision=revision+1,updated_at=now() WHERE id=w.id RETURNING * INTO w;
  RETURN private.member_finish_request(_request_id,'withdrawal_update',payload,private.member_withdrawal_json(w));
END $$;
CREATE FUNCTION public.member_review_withdrawal(_withdrawal_id uuid,_status text,_note text,
  _expected_revision integer,_request_id uuid) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; payload jsonb; cached jsonb; w private.member_withdrawals;
BEGIN
  actor:=private.member_require_admin();
  IF _status IS NULL OR _status NOT IN ('reviewing','needs_information','policy_hold','rejected') OR _note IS NULL
    OR char_length(btrim(_note)) NOT BETWEEN 1 AND 2000 OR btrim(_note) !~ '[^[:space:]]'
    OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'MEMBER_INVALID'; END IF;
  payload:=jsonb_build_array(_withdrawal_id,_status,btrim(_note),_expected_revision);
  cached:=private.member_cached_request(_request_id,'withdrawal_review',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  SELECT * INTO w FROM private.member_withdrawals WHERE id=_withdrawal_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
  IF w.revision<>_expected_revision THEN RAISE EXCEPTION 'MEMBER_CONFLICT'; END IF;
  IF w.status IN ('withdrawn','rejected') THEN RAISE EXCEPTION 'MEMBER_TRANSITION'; END IF;
  INSERT INTO private.member_withdrawal_events(withdrawal_id,actor_id,actor_role,action,previous_status,next_status,note)
    VALUES(w.id,actor,'admin','reviewed',w.status,_status,btrim(_note));
  UPDATE private.member_withdrawals SET status=_status,revision=revision+1,updated_at=now() WHERE id=w.id RETURNING * INTO w;
  RETURN private.member_finish_request(_request_id,'withdrawal_review',payload,private.member_withdrawal_json(w));
END $$;

REVOKE ALL ON FUNCTION private.member_require_user(),private.member_require_admin(),
  private.member_cached_request(uuid,text,jsonb),private.member_finish_request(uuid,text,jsonb,jsonb),
  private.member_preference_revision(),private.member_withdrawal_json(private.member_withdrawals)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.member_get_preferences(),public.member_save_preferences(boolean,boolean,boolean,integer,uuid),
  public.member_list_withdrawals(boolean,text,integer),public.member_get_withdrawal(uuid),
  public.member_request_withdrawal(text,boolean,uuid),public.member_update_withdrawal(uuid,text,text,integer,uuid),
  public.member_review_withdrawal(uuid,text,text,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.member_get_preferences(),public.member_save_preferences(boolean,boolean,boolean,integer,uuid),
  public.member_list_withdrawals(boolean,text,integer),public.member_get_withdrawal(uuid),
  public.member_request_withdrawal(text,boolean,uuid),public.member_update_withdrawal(uuid,text,text,integer,uuid),
  public.member_review_withdrawal(uuid,text,text,integer,uuid) TO authenticated;
COMMIT;
