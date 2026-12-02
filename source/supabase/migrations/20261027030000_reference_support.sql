-- Daon new design: internal support, editorial FAQ/notices and versioned policies.
-- No external messaging, invented policy text, retention job or hosted DB action.
-- Requires existing private.has_role/auth.uid. Private storage is RPC-only.
BEGIN;

CREATE TABLE private.support_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  hours text CHECK (char_length(hours) <= 2000),
  timezone text NOT NULL DEFAULT 'Asia/Seoul',
  introduction text CHECK (char_length(introduction) <= 2000),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO private.support_settings(singleton) VALUES (true);

CREATE TABLE private.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  topic text NOT NULL CHECK (topic IN ('booking','account','error','onboarding','other')),
  subject text NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.support_tickets(owner_id, updated_at DESC, id);
CREATE INDEX ON private.support_tickets(status, updated_at DESC, id);
CREATE TABLE private.support_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES private.support_tickets(id),
  author_id uuid NOT NULL REFERENCES auth.users(id),
  author_role text NOT NULL CHECK (author_role IN ('customer','staff')),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.support_messages(ticket_id, id);
CREATE INDEX ON private.support_messages(author_id, created_at);

-- Saved revisions are immutable through the application API. Editing a published
-- document prepares a new draft; the previously published snapshot remains live
-- until an explicit publish/unpublish operation. No policy body is seeded.
CREATE TABLE private.support_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('faq','notice','policy')),
  category text NOT NULL CHECK (char_length(category) BETWEEN 1 AND 60),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  published_revision integer,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((published_revision IS NULL) = (published_at IS NULL))
);
CREATE TABLE private.support_document_revisions (
  document_id uuid NOT NULL REFERENCES private.support_documents(id),
  revision integer NOT NULL CHECK (revision > 0),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 20000),
  version text NOT NULL CHECK (char_length(btrim(version)) BETWEEN 1 AND 50),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(document_id, revision)
);
ALTER TABLE private.support_documents ADD CONSTRAINT support_published_revision_fk
  FOREIGN KEY (id,published_revision) REFERENCES private.support_document_revisions(document_id,revision)
  DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX support_one_published_policy_type ON private.support_documents(category)
  WHERE kind='policy' AND published_revision IS NOT NULL;

CREATE TABLE private.support_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id uuid REFERENCES private.support_tickets(id),
  document_id uuid REFERENCES private.support_documents(id),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  action text NOT NULL,
  revision integer,
  previous_status text,
  next_status text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.support_events(document_id, action, revision);
CREATE TABLE private.support_requests (
  actor_id uuid NOT NULL REFERENCES auth.users(id), request_id uuid NOT NULL,
  operation text NOT NULL, payload jsonb NOT NULL, response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,request_id)
);

ALTER TABLE private.support_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_document_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_settings,private.support_tickets,private.support_messages,
  private.support_documents,private.support_document_revisions,private.support_events,private.support_requests
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.support_messages_id_seq,private.support_events_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.support_require_user() RETURNS uuid LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'SUPPORT_AUTH_REQUIRED'; END IF;
  RETURN auth.uid();
END $$;
CREATE FUNCTION private.support_require_admin() RETURNS uuid LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM private.support_require_user();
  IF NOT private.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'SUPPORT_FORBIDDEN'; END IF;
  RETURN auth.uid();
END $$;
CREATE FUNCTION private.support_cached_request(_request_id uuid,_operation text,_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r private.support_requests;
BEGIN
  PERFORM private.support_require_user();
  IF _request_id IS NULL THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:request:'||auth.uid()::text||':'||_request_id::text,0));
  SELECT * INTO r FROM private.support_requests WHERE actor_id=auth.uid() AND request_id=_request_id;
  IF FOUND THEN
    IF r.operation<>_operation OR r.payload IS DISTINCT FROM _payload THEN RAISE EXCEPTION 'SUPPORT_REQUEST_CONFLICT'; END IF;
    RETURN r.response;
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION private.support_finish_request(_request_id uuid,_operation text,_payload jsonb,_response jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO private.support_requests(actor_id,request_id,operation,payload,response)
    VALUES(auth.uid(),_request_id,_operation,_payload,_response);
  RETURN _response;
END $$;

CREATE FUNCTION public.support_public_settings() RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('hours',hours,'timezone',timezone,'introduction',introduction,'revision',revision)
    FROM private.support_settings WHERE singleton=true;
$$;
CREATE FUNCTION public.support_save_settings(_hours text,_timezone text,_introduction text,_expected_revision integer,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE payload jsonb; cached jsonb; result jsonb; current_revision integer;
BEGIN
  PERFORM private.support_require_admin();
  IF _timezone IS NULL OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=_timezone)
    OR char_length(COALESCE(_hours,''))>2000 OR char_length(COALESCE(_introduction,''))>2000
    OR _expected_revision IS NULL OR _expected_revision<0 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_hours,_timezone,_introduction,_expected_revision);
  cached:=private.support_cached_request(_request_id,'settings',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  SELECT revision INTO current_revision FROM private.support_settings WHERE singleton=true FOR UPDATE;
  IF current_revision<>_expected_revision THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
  UPDATE private.support_settings SET hours=NULLIF(btrim(_hours),''),timezone=_timezone,
    introduction=NULLIF(btrim(_introduction),''),revision=revision+1,updated_at=now() WHERE singleton=true;
  INSERT INTO private.support_events(actor_id,action,revision) VALUES(auth.uid(),'settings_saved',current_revision+1);
  result:=public.support_public_settings();
  RETURN private.support_finish_request(_request_id,'settings',payload,result);
END $$;

CREATE FUNCTION public.support_create_ticket(_topic text,_subject text,_body text,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE payload jsonb; cached jsonb; result jsonb; ticket_id uuid;
BEGIN
  PERFORM private.support_require_user();
  IF _topic IS NULL OR _topic NOT IN ('booking','account','error','onboarding','other')
    OR _subject IS NULL OR char_length(btrim(_subject)) NOT BETWEEN 1 AND 160
    OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_topic,btrim(_subject),btrim(_body));
  cached:=private.support_cached_request(_request_id,'ticket_create',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  -- Daon abuse boundary, not a borrowed service promise: 5 new tickets/hour.
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:actor:'||auth.uid()::text,0));
  IF (SELECT count(*) FROM private.support_tickets WHERE owner_id=auth.uid() AND created_at>now()-interval '1 hour')>=5
    THEN RAISE EXCEPTION 'SUPPORT_RATE_LIMIT'; END IF;
  INSERT INTO private.support_tickets(owner_id,topic,subject) VALUES(auth.uid(),_topic,btrim(_subject)) RETURNING id INTO ticket_id;
  INSERT INTO private.support_messages(ticket_id,author_id,author_role,body) VALUES(ticket_id,auth.uid(),'customer',btrim(_body));
  INSERT INTO private.support_events(ticket_id,actor_id,action,next_status) VALUES(ticket_id,auth.uid(),'ticket_created','open');
  result:=jsonb_build_object('ticketId',ticket_id,'page',1);
  RETURN private.support_finish_request(_request_id,'ticket_create',payload,result);
END $$;

CREATE FUNCTION public.support_list_tickets(_admin boolean DEFAULT false,_status text DEFAULT 'all',_query text DEFAULT '',_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb; total bigint;
BEGIN
  PERFORM private.support_require_user();
  IF _admin IS NULL OR _status IS NULL OR _status NOT IN ('all','open','in_progress','resolved','closed')
    OR _query IS NULL OR char_length(_query)>100 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  IF _admin THEN PERFORM private.support_require_admin(); END IF;
  SELECT count(*) INTO total FROM private.support_tickets t WHERE (_admin OR t.owner_id=auth.uid())
    AND (_status='all' OR t.status=_status) AND position(lower(btrim(_query)) IN lower(t.subject))>0;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'topic',t.topic,'subject',t.subject,'status',t.status,
    'revision',t.revision,'createdAt',t.created_at,'updatedAt',t.updated_at) ORDER BY t.updated_at DESC,t.id),'[]') INTO items
    FROM (SELECT * FROM private.support_tickets t WHERE (_admin OR t.owner_id=auth.uid())
      AND (_status='all' OR t.status=_status) AND position(lower(btrim(_query)) IN lower(t.subject))>0
      ORDER BY updated_at DESC,id LIMIT 20 OFFSET (_page-1)*20) t;
  RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20,'canManage',_admin);
END $$;

CREATE FUNCTION public.support_get_ticket(_ticket_id uuid,_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE ticket private.support_tickets; messages jsonb; total bigint; staff boolean; events jsonb;
BEGIN
  PERFORM private.support_require_user();
  IF _ticket_id IS NULL OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  SELECT * INTO ticket FROM private.support_tickets WHERE id=_ticket_id;
  staff:=private.has_role(auth.uid(),'admin');
  IF ticket.id IS NULL OR (ticket.owner_id<>auth.uid() AND NOT staff) THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  SELECT count(*) INTO total FROM private.support_messages WHERE ticket_id=_ticket_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.id::text,'authorRole',m.author_role,'body',m.body,'createdAt',m.created_at) ORDER BY m.id),'[]') INTO messages
    FROM (SELECT * FROM private.support_messages WHERE ticket_id=_ticket_id ORDER BY id LIMIT 50 OFFSET (_page-1)*50) m;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id::text,'action',e.action,'previousStatus',e.previous_status,
    'nextStatus',e.next_status,'createdAt',e.created_at) ORDER BY e.id DESC),'[]') INTO events
    FROM (SELECT * FROM private.support_events WHERE ticket_id=_ticket_id ORDER BY id DESC LIMIT 50) e;
  RETURN jsonb_build_object('ticket',jsonb_build_object('id',ticket.id,'topic',ticket.topic,'subject',ticket.subject,
    'status',ticket.status,'revision',ticket.revision,'createdAt',ticket.created_at,'updatedAt',ticket.updated_at),
    'messages',messages,'messageTotal',total,'page',_page,'size',50,'canManage',staff,'events',events);
END $$;

CREATE FUNCTION public.support_send_message(_ticket_id uuid,_body text,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE ticket private.support_tickets; payload jsonb; cached jsonb; result jsonb; staff boolean; next_state text; message_id bigint; total bigint;
BEGIN
  PERFORM private.support_require_user();
  IF _ticket_id IS NULL OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  staff:=private.has_role(auth.uid(),'admin');
  SELECT * INTO ticket FROM private.support_tickets WHERE id=_ticket_id;
  IF ticket.id IS NULL OR (ticket.owner_id<>auth.uid() AND NOT staff) THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  payload:=jsonb_build_array(_ticket_id,btrim(_body));
  cached:=private.support_cached_request(_request_id,'message_send',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:actor:'||auth.uid()::text,0));
  IF (SELECT count(*) FROM private.support_messages WHERE author_id=auth.uid() AND created_at>now()-interval '1 hour') >= (CASE WHEN staff THEN 120 ELSE 30 END)
    THEN RAISE EXCEPTION 'SUPPORT_RATE_LIMIT'; END IF;
  SELECT * INTO ticket FROM private.support_tickets WHERE id=_ticket_id FOR UPDATE;
  next_state:=CASE WHEN staff AND ticket.owner_id<>auth.uid() THEN 'in_progress' ELSE 'open' END;
  INSERT INTO private.support_messages(ticket_id,author_id,author_role,body)
    VALUES(_ticket_id,auth.uid(),CASE WHEN staff AND ticket.owner_id<>auth.uid() THEN 'staff' ELSE 'customer' END,btrim(_body)) RETURNING id INTO message_id;
  UPDATE private.support_tickets SET status=next_state,revision=revision+1,updated_at=now() WHERE id=_ticket_id;
  INSERT INTO private.support_events(ticket_id,actor_id,action,previous_status,next_status)
    VALUES(_ticket_id,auth.uid(),'message_added',ticket.status,next_state);
  SELECT count(*) INTO total FROM private.support_messages WHERE ticket_id=_ticket_id;
  result:=jsonb_build_object('ticketId',_ticket_id,'messageId',message_id::text,'page',greatest(1,ceil(total/50.0)::integer));
  RETURN private.support_finish_request(_request_id,'message_send',payload,result);
END $$;

CREATE FUNCTION public.support_set_ticket_status(_ticket_id uuid,_status text,_expected_revision integer,_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE ticket private.support_tickets; payload jsonb; cached jsonb; result jsonb;
BEGIN
  PERFORM private.support_require_admin();
  IF _ticket_id IS NULL OR _status IS NULL OR _status NOT IN ('open','in_progress','resolved','closed')
    OR _expected_revision IS NULL OR _expected_revision<1 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_ticket_id,_status,_expected_revision);
  cached:=private.support_cached_request(_request_id,'ticket_status',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  SELECT * INTO ticket FROM private.support_tickets WHERE id=_ticket_id FOR UPDATE;
  IF ticket.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  IF ticket.revision<>_expected_revision THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
  UPDATE private.support_tickets SET status=_status,revision=revision+1,updated_at=now() WHERE id=_ticket_id;
  INSERT INTO private.support_events(ticket_id,actor_id,action,previous_status,next_status)
    VALUES(_ticket_id,auth.uid(),'status_changed',ticket.status,_status);
  result:=jsonb_build_object('ticketId',_ticket_id,'status',_status,'revision',ticket.revision+1);
  RETURN private.support_finish_request(_request_id,'ticket_status',payload,result);
END $$;

CREATE FUNCTION private.support_document_json(_document private.support_documents,_revision private.support_document_revisions,_admin boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_document.id,'kind',_document.kind,'category',_document.category,
   'title',_revision.title,'body',_revision.body,'version',_revision.version,'revision',_revision.revision,
   'publishedRevision',_document.published_revision,'publishedAt',_document.published_at,
   'recordedAt',_revision.recorded_at,'hasUnpublishedChanges',CASE WHEN _admin THEN _document.published_revision IS DISTINCT FROM _document.revision ELSE false END);
$$;
CREATE FUNCTION public.support_list_documents(_kind text,_query text DEFAULT '',_page integer DEFAULT 1,_admin boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb; total bigint;
BEGIN
  IF _kind IS NULL OR _kind NOT IN ('faq','notice','policy') OR _query IS NULL OR char_length(_query)>100
    OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _admin IS NULL THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  IF _admin THEN PERFORM private.support_require_admin(); END IF;
  SELECT count(*) INTO total FROM private.support_documents d JOIN private.support_document_revisions r
    ON r.document_id=d.id AND r.revision=CASE WHEN _admin THEN d.revision ELSE d.published_revision END
    WHERE d.kind=_kind AND position(lower(btrim(_query)) IN lower(r.title||' '||r.body))>0;
  SELECT COALESCE(jsonb_agg(q.item ORDER BY q.sort_time DESC,q.id),'[]') INTO items FROM (
    SELECT private.support_document_json(d,r,_admin) AS item,COALESCE(d.published_at,d.updated_at) AS sort_time,d.id
      FROM private.support_documents d JOIN private.support_document_revisions r
      ON r.document_id=d.id AND r.revision=CASE WHEN _admin THEN d.revision ELSE d.published_revision END
      WHERE d.kind=_kind AND position(lower(btrim(_query)) IN lower(r.title||' '||r.body))>0
      ORDER BY COALESCE(d.published_at,d.updated_at) DESC,d.id LIMIT 20 OFFSET (_page-1)*20) q;
  RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20);
END $$;
CREATE FUNCTION public.support_get_document(_document_id uuid,_admin boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; r private.support_document_revisions; history jsonb:='[]';
BEGIN
  IF _document_id IS NULL OR _admin IS NULL THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  IF _admin THEN PERFORM private.support_require_admin(); END IF;
  SELECT * INTO d FROM private.support_documents WHERE id=_document_id;
  IF d.id IS NULL OR (NOT _admin AND d.published_revision IS NULL) THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  SELECT * INTO r FROM private.support_document_revisions WHERE document_id=d.id
    AND revision=CASE WHEN _admin THEN d.revision ELSE d.published_revision END;
  IF _admin THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('revision',s.revision,'title',s.title,'body',s.body,'version',s.version,'recordedAt',s.recorded_at)
      ORDER BY s.revision DESC),'[]') INTO history FROM private.support_document_revisions s WHERE document_id=d.id;
  END IF;
  RETURN jsonb_build_object('document',private.support_document_json(d,r,_admin),'history',history);
END $$;

CREATE FUNCTION public.support_save_document(_document_id uuid,_kind text,_category text,_title text,_body text,_version text,_expected_revision integer,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; payload jsonb; cached jsonb; result jsonb;
BEGIN
  PERFORM private.support_require_admin();
  IF _kind IS NULL OR _kind NOT IN ('faq','notice','policy') OR _category IS NULL OR char_length(btrim(_category)) NOT BETWEEN 1 AND 60
    OR _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 160 OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 20000
    OR _version IS NULL OR char_length(btrim(_version)) NOT BETWEEN 1 AND 50 OR _expected_revision IS NULL OR _expected_revision<0
    OR (_kind='policy' AND _category NOT IN ('terms','privacy','marketing','reviews','third_party','other')) THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_document_id,_kind,btrim(_category),btrim(_title),btrim(_body),btrim(_version),_expected_revision);
  cached:=private.support_cached_request(_request_id,'document_save',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  IF _document_id IS NULL THEN
    IF _expected_revision<>0 THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
    INSERT INTO private.support_documents(kind,category) VALUES(_kind,btrim(_category)) RETURNING * INTO d;
  ELSE
    SELECT * INTO d FROM private.support_documents WHERE id=_document_id FOR UPDATE;
    IF d.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
    IF d.revision<>_expected_revision OR d.kind<>_kind OR d.category<>btrim(_category) THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
    UPDATE private.support_documents SET revision=revision+1,updated_at=now() WHERE id=d.id RETURNING * INTO d;
  END IF;
  INSERT INTO private.support_document_revisions(document_id,revision,title,body,version,actor_id)
    VALUES(d.id,d.revision,btrim(_title),btrim(_body),btrim(_version),auth.uid());
  INSERT INTO private.support_events(document_id,actor_id,action,revision) VALUES(d.id,auth.uid(),'document_saved',d.revision);
  result:=jsonb_build_object('documentId',d.id,'revision',d.revision);
  RETURN private.support_finish_request(_request_id,'document_save',payload,result);
END $$;
CREATE FUNCTION public.support_publish_document(_document_id uuid,_expected_revision integer,_publish boolean,_policy_confirmed boolean,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; payload jsonb; cached jsonb; result jsonb; current_version text;
BEGIN
  PERFORM private.support_require_admin();
  IF _document_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _publish IS NULL OR _policy_confirmed IS NULL THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_document_id,_expected_revision,_publish,_policy_confirmed);
  cached:=private.support_cached_request(_request_id,'document_publish',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  -- Serialize publication across documents so one effective policy/category wins.
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:publication',0));
  SELECT * INTO d FROM private.support_documents WHERE id=_document_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  IF d.revision<>_expected_revision THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
  IF _publish AND d.kind='policy' THEN
    IF NOT _policy_confirmed THEN RAISE EXCEPTION 'SUPPORT_POLICY_CONFIRM_REQUIRED'; END IF;
    SELECT version INTO current_version FROM private.support_document_revisions WHERE document_id=d.id AND revision=d.revision;
    IF EXISTS(SELECT 1 FROM private.support_document_revisions r JOIN private.support_events e
      ON e.document_id=r.document_id AND e.revision=r.revision AND e.action='document_published'
      WHERE r.document_id=d.id AND r.revision<>d.revision AND lower(r.version)=lower(current_version))
      THEN RAISE EXCEPTION 'SUPPORT_POLICY_VERSION_REQUIRED'; END IF;
    IF EXISTS(SELECT 1 FROM private.support_documents WHERE id<>d.id AND kind='policy' AND category=d.category AND published_revision IS NOT NULL)
      THEN RAISE EXCEPTION 'SUPPORT_POLICY_ALREADY_PUBLISHED'; END IF;
  END IF;
  UPDATE private.support_documents SET published_revision=CASE WHEN _publish THEN revision ELSE NULL END,
    published_at=CASE WHEN _publish THEN now() ELSE NULL END,updated_at=now() WHERE id=d.id;
  INSERT INTO private.support_events(document_id,actor_id,action,revision) VALUES(d.id,auth.uid(),CASE WHEN _publish THEN 'document_published' ELSE 'document_unpublished' END,d.revision);
  result:=jsonb_build_object('documentId',d.id,'published',_publish,'revision',d.revision);
  RETURN private.support_finish_request(_request_id,'document_publish',payload,result);
END $$;

REVOKE ALL ON FUNCTION private.support_require_user(),private.support_require_admin(),
  private.support_cached_request(uuid,text,jsonb),private.support_finish_request(uuid,text,jsonb,jsonb),
  private.support_document_json(private.support_documents,private.support_document_revisions,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.support_public_settings(),public.support_save_settings(text,text,text,integer,uuid),
  public.support_create_ticket(text,text,text,uuid),public.support_list_tickets(boolean,text,text,integer),
  public.support_get_ticket(uuid,integer),public.support_send_message(uuid,text,uuid),public.support_set_ticket_status(uuid,text,integer,uuid),
  public.support_list_documents(text,text,integer,boolean),public.support_get_document(uuid,boolean),
  public.support_save_document(uuid,text,text,text,text,text,integer,uuid),public.support_publish_document(uuid,integer,boolean,boolean,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.support_public_settings(),public.support_list_documents(text,text,integer,boolean),public.support_get_document(uuid,boolean) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.support_save_settings(text,text,text,integer,uuid),public.support_create_ticket(text,text,text,uuid),
  public.support_list_tickets(boolean,text,text,integer),public.support_get_ticket(uuid,integer),public.support_send_message(uuid,text,uuid),
  public.support_set_ticket_status(uuid,text,integer,uuid),public.support_save_document(uuid,text,text,text,text,text,integer,uuid),
  public.support_publish_document(uuid,integer,boolean,boolean,uuid) TO authenticated;
COMMIT;
