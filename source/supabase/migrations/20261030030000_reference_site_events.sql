-- Local editorial events. Reuses the existing support admin authorization and
-- caller/request idempotency ledger. No rewards, enrolment, outbound sharing or
-- production activation. Existing support documents and SQL remain unchanged.
BEGIN;
CREATE TABLE private.site_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 published_revision integer,
 publication_revision integer NOT NULL DEFAULT 0 CHECK(publication_revision>=0),
 published_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((published_revision IS NULL)=(published_at IS NULL))
);
CREATE TABLE private.site_event_revisions (
 event_id uuid NOT NULL REFERENCES private.site_events(id),
 revision integer NOT NULL CHECK(revision>0),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 120 AND title ~ '[^[:space:]]'),
 summary text NOT NULL CHECK(char_length(summary) BETWEEN 1 AND 240 AND summary ~ '[^[:space:]]'),
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 12000 AND body ~ '[^[:space:]]'),
 terms text NOT NULL CHECK(char_length(terms) BETWEEN 1 AND 4000 AND terms ~ '[^[:space:]]'),
 image_key text NOT NULL CHECK(image_key IN('stars','lantern')),
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),
 trial_only boolean NOT NULL DEFAULT true CHECK(trial_only),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(event_id,revision)
);
ALTER TABLE private.site_events ADD CONSTRAINT site_event_published_revision_fk
 FOREIGN KEY(id,published_revision) REFERENCES private.site_event_revisions(event_id,revision)
 DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE private.site_event_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event_id uuid NOT NULL REFERENCES private.site_events(id),
 actor_id uuid NOT NULL REFERENCES auth.users(id),
 action text NOT NULL CHECK(action IN('saved','published','unpublished')),
 revision integer NOT NULL,
 publication_revision integer NOT NULL,
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 240 AND reason ~ '[^[:space:]]'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON private.site_event_audit(event_id,id);
ALTER TABLE private.site_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.site_event_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.site_event_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.site_events,private.site_event_revisions,private.site_event_audit
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.site_event_audit_id_seq FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.site_event_json(_event private.site_events,_revision private.site_event_revisions,_now timestamptz,_admin boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_event.id,'title',_revision.title,'summary',_revision.summary,
 'body',_revision.body,'terms',_revision.terms,'imageKey',_revision.image_key,
 'startsAt',_revision.starts_at,'endsAt',_revision.ends_at,'trialOnly',_revision.trial_only,
 'phase',CASE WHEN _now<_revision.starts_at THEN 'upcoming' WHEN _now>=_revision.ends_at THEN 'ended' ELSE 'ongoing' END,
 'published',_event.published_revision IS NOT NULL,'publishedAt',_event.published_at)
 || CASE WHEN _admin THEN jsonb_build_object('revision',_event.revision,'publicationRevision',_event.publication_revision,
 'publishedRevision',_event.published_revision,'hasUnpublishedChanges',_event.published_revision IS DISTINCT FROM _event.revision)
 ELSE '{}'::jsonb END;
$$;
CREATE FUNCTION public.site_event_list(_phase text DEFAULT 'all',_query text DEFAULT '',_page integer DEFAULT 1,_admin boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE total integer; page_no integer; items jsonb; instant timestamptz:=statement_timestamp();
BEGIN
 IF _phase IS NULL OR _phase NOT IN('all','upcoming','ongoing','ended') OR _query IS NULL OR char_length(_query)>80
 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _admin IS NULL THEN RAISE EXCEPTION 'EVENT_INVALID'; END IF;
 IF _admin THEN PERFORM private.support_require_admin(); END IF;
 SELECT count(*) INTO total FROM private.site_events e JOIN private.site_event_revisions r
 ON r.event_id=e.id AND r.revision=CASE WHEN _admin THEN e.revision ELSE e.published_revision END
 WHERE position(lower(btrim(_query)) IN lower(r.title||' '||r.summary))>0
 AND (_phase='all' OR _phase=CASE WHEN instant<r.starts_at THEN 'upcoming' WHEN instant>=r.ends_at THEN 'ended' ELSE 'ongoing' END);
 page_no:=least(_page,greatest(1,(total+19)/20));
 SELECT coalesce(jsonb_agg(t.item ORDER BY t.starts_at DESC,t.id),'[]') INTO items FROM (
 SELECT private.site_event_json(e,r,instant,_admin)-'body'-'terms' item,r.starts_at,e.id
 FROM private.site_events e JOIN private.site_event_revisions r
 ON r.event_id=e.id AND r.revision=CASE WHEN _admin THEN e.revision ELSE e.published_revision END
 WHERE position(lower(btrim(_query)) IN lower(r.title||' '||r.summary))>0
 AND (_phase='all' OR _phase=CASE WHEN instant<r.starts_at THEN 'upcoming' WHEN instant>=r.ends_at THEN 'ended' ELSE 'ongoing' END)
 ORDER BY r.starts_at DESC,e.id LIMIT 20 OFFSET (page_no-1)*20)t;
 RETURN jsonb_build_object('items',items,'total',total,'page',page_no,'size',20,'serverNow',instant);
END $$;
CREATE FUNCTION public.site_event_get(_id uuid,_admin boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e private.site_events;r private.site_event_revisions;history jsonb:='[]';
BEGIN
 IF _id IS NULL OR _admin IS NULL THEN RAISE EXCEPTION 'EVENT_INVALID'; END IF;
 IF _admin THEN PERFORM private.support_require_admin(); END IF;
 SELECT * INTO e FROM private.site_events WHERE id=_id;
 IF e.id IS NULL OR (NOT _admin AND e.published_revision IS NULL) THEN RAISE EXCEPTION 'EVENT_NOT_FOUND'; END IF;
 SELECT * INTO r FROM private.site_event_revisions WHERE event_id=e.id
 AND revision=CASE WHEN _admin THEN e.revision ELSE e.published_revision END;
 IF _admin THEN SELECT coalesce(jsonb_agg(jsonb_build_object('action',a.action,'revision',a.revision,
 'publicationRevision',a.publication_revision,'reason',a.reason,'createdAt',a.created_at) ORDER BY a.id DESC),'[]')
 INTO history FROM private.site_event_audit a WHERE a.event_id=e.id; END IF;
 RETURN jsonb_build_object('event',private.site_event_json(e,r,statement_timestamp(),_admin),'history',history,'serverNow',statement_timestamp());
END $$;
CREATE FUNCTION public.site_event_save(_id uuid,_title text,_summary text,_body text,_terms text,_image_key text,
 _starts_at timestamptz,_ends_at timestamptz,_expected_revision integer,_reason text,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e private.site_events;payload jsonb;cached jsonb;result jsonb;
BEGIN
 PERFORM private.support_require_admin();
 IF _title IS NULL OR char_length(btrim(_title)) NOT BETWEEN 1 AND 120 OR _title !~ '[^[:space:]]'
 OR _summary IS NULL OR char_length(btrim(_summary)) NOT BETWEEN 1 AND 240 OR _summary !~ '[^[:space:]]'
 OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 12000 OR _body !~ '[^[:space:]]'
 OR _terms IS NULL OR char_length(btrim(_terms)) NOT BETWEEN 1 AND 4000 OR _terms !~ '[^[:space:]]'
 OR _image_key IS NULL OR _image_key NOT IN('stars','lantern')
 OR _starts_at IS NULL OR _ends_at IS NULL OR NOT isfinite(_starts_at) OR NOT isfinite(_ends_at) OR _ends_at<=_starts_at
 OR _expected_revision IS NULL OR _expected_revision<0
 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 240 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'EVENT_INVALID'; END IF;
 payload:=jsonb_build_array(_id,btrim(_title),btrim(_summary),btrim(_body),btrim(_terms),_image_key,_starts_at,_ends_at,_expected_revision,btrim(_reason));
 cached:=private.support_cached_request(_request_id,'site_event_save',payload);IF cached IS NOT NULL THEN RETURN cached; END IF;
 IF _id IS NULL THEN
  IF _expected_revision<>0 THEN RAISE EXCEPTION 'EVENT_CONFLICT'; END IF;
  INSERT INTO private.site_events DEFAULT VALUES RETURNING * INTO e;
 ELSE
  SELECT * INTO e FROM private.site_events WHERE id=_id FOR UPDATE;
  IF e.id IS NULL THEN RAISE EXCEPTION 'EVENT_NOT_FOUND'; END IF;
  IF e.revision<>_expected_revision THEN RAISE EXCEPTION 'EVENT_CONFLICT'; END IF;
  UPDATE private.site_events SET revision=revision+1,updated_at=clock_timestamp() WHERE id=e.id RETURNING * INTO e;
 END IF;
 INSERT INTO private.site_event_revisions(event_id,revision,title,summary,body,terms,image_key,starts_at,ends_at,actor_id)
 VALUES(e.id,e.revision,btrim(_title),btrim(_summary),btrim(_body),btrim(_terms),_image_key,_starts_at,_ends_at,auth.uid());
 INSERT INTO private.site_event_audit(event_id,actor_id,action,revision,publication_revision,reason)
 VALUES(e.id,auth.uid(),'saved',e.revision,e.publication_revision,btrim(_reason));
 result:=jsonb_build_object('id',e.id,'revision',e.revision,'publicationRevision',e.publication_revision);
 RETURN private.support_finish_request(_request_id,'site_event_save',payload,result);
END $$;
CREATE FUNCTION public.site_event_publish(_id uuid,_publish boolean,_expected_revision integer,
 _expected_publication_revision integer,_reason text,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e private.site_events;payload jsonb;cached jsonb;result jsonb;
BEGIN
 PERFORM private.support_require_admin();
 IF _id IS NULL OR _publish IS NULL OR _expected_revision IS NULL OR _expected_revision<1
 OR _expected_publication_revision IS NULL OR _expected_publication_revision<0
 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 240 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'EVENT_INVALID'; END IF;
 payload:=jsonb_build_array(_id,_publish,_expected_revision,_expected_publication_revision,btrim(_reason));
 cached:=private.support_cached_request(_request_id,'site_event_publish',payload);IF cached IS NOT NULL THEN RETURN cached; END IF;
 SELECT * INTO e FROM private.site_events WHERE id=_id FOR UPDATE;
 IF e.id IS NULL THEN RAISE EXCEPTION 'EVENT_NOT_FOUND'; END IF;
 IF e.revision<>_expected_revision OR e.publication_revision<>_expected_publication_revision THEN RAISE EXCEPTION 'EVENT_CONFLICT'; END IF;
 UPDATE private.site_events SET published_revision=CASE WHEN _publish THEN revision ELSE NULL END,
 published_at=CASE WHEN _publish THEN clock_timestamp() ELSE NULL END,
 publication_revision=publication_revision+1,updated_at=clock_timestamp() WHERE id=e.id RETURNING * INTO e;
 INSERT INTO private.site_event_audit(event_id,actor_id,action,revision,publication_revision,reason)
 VALUES(e.id,auth.uid(),CASE WHEN _publish THEN 'published' ELSE 'unpublished' END,e.revision,e.publication_revision,btrim(_reason));
 result:=jsonb_build_object('id',e.id,'revision',e.revision,'publicationRevision',e.publication_revision,'published',_publish);
 RETURN private.support_finish_request(_request_id,'site_event_publish',payload,result);
END $$;
REVOKE ALL ON FUNCTION private.site_event_json(private.site_events,private.site_event_revisions,timestamptz,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.site_event_list(text,text,integer,boolean),public.site_event_get(uuid,boolean),
 public.site_event_save(uuid,text,text,text,text,text,timestamptz,timestamptz,integer,text,uuid),
 public.site_event_publish(uuid,boolean,integer,integer,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.site_event_list(text,text,integer,boolean),public.site_event_get(uuid,boolean) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.site_event_save(uuid,text,text,text,text,text,timestamptz,timestamptz,integer,text,uuid),
 public.site_event_publish(uuid,boolean,integer,integer,text,uuid) TO authenticated;
COMMIT;
