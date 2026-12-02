-- Append only: existing public FAQ and published snapshots remain public.
-- Counselor work guidance is a separate Daon design, not the source public FAQ.
BEGIN;
ALTER TABLE private.support_documents ADD COLUMN audience text NOT NULL DEFAULT 'public'
 CHECK (audience IN ('public','counselor'));
ALTER TABLE private.support_document_revisions
 ADD COLUMN purpose text NOT NULL DEFAULT 'general' CHECK (purpose IN ('general','booking','onboarding')),
 ADD COLUMN action text NOT NULL DEFAULT 'none' CHECK (action IN ('none','booking','inquiry','onboarding')),
 ADD COLUMN sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999);
ALTER TABLE private.support_events ADD COLUMN details jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE FUNCTION private.support_require_internal_reader() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid:=private.support_require_user();
BEGIN
 IF NOT private.has_role(actor,'admin') AND NOT EXISTS(SELECT 1 FROM public.tarotists WHERE user_id=actor)
 THEN RAISE EXCEPTION 'SUPPORT_READER_REQUIRED'; END IF;
 RETURN actor;
END $$;

CREATE OR REPLACE FUNCTION private.support_document_json(_document private.support_documents,_revision private.support_document_revisions,_admin boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_document.id,'kind',_document.kind,'category',_document.category,
 'title',_revision.title,'body',_revision.body,'version',_revision.version,'revision',_revision.revision,
 'publishedRevision',_document.published_revision,'publishedAt',_document.published_at,
 'publicationRevision',_document.publication_revision,'recordedAt',_revision.recorded_at,
 'hasUnpublishedChanges',CASE WHEN _admin THEN _document.published_revision IS DISTINCT FROM _document.revision ELSE false END,
 'audience',_document.audience,'purpose',_revision.purpose,'action',_revision.action,'sortOrder',_revision.sort_order);
$$;

CREATE FUNCTION public.support_list_documents_v2(_kind text,_query text DEFAULT '',_page integer DEFAULT 1,
 _admin boolean DEFAULT false,_audience text DEFAULT 'public',_purpose text DEFAULT 'all')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE items jsonb; total bigint;
BEGIN
 IF _kind IS NULL OR _kind NOT IN ('faq','notice','policy') OR _query IS NULL OR char_length(_query)>100
 OR _page IS NULL OR _page NOT BETWEEN 1 AND 10000 OR _admin IS NULL
 OR _audience IS NULL OR _audience NOT IN ('public','counselor','all')
 OR _purpose IS NULL OR _purpose NOT IN ('all','general','booking','onboarding') THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 IF _admin THEN PERFORM private.support_require_admin();
 ELSIF _audience='counselor' THEN PERFORM private.support_require_internal_reader();
 ELSIF _audience<>'public' THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 SELECT count(*) INTO total FROM private.support_documents d JOIN private.support_document_revisions r
 ON r.document_id=d.id AND r.revision=CASE WHEN _admin THEN d.revision ELSE d.published_revision END
 WHERE d.kind=_kind AND (_audience='all' OR d.audience=_audience)
 AND (_purpose='all' OR r.purpose=_purpose) AND position(lower(btrim(_query)) IN lower(r.title||' '||r.body))>0;
 SELECT COALESCE(jsonb_agg(q.item ORDER BY q.sort_order,q.sort_time DESC,q.id),'[]') INTO items FROM (
 SELECT private.support_document_json(d,r,_admin) item,r.sort_order,COALESCE(d.published_at,d.updated_at) sort_time,d.id
 FROM private.support_documents d JOIN private.support_document_revisions r
 ON r.document_id=d.id AND r.revision=CASE WHEN _admin THEN d.revision ELSE d.published_revision END
 WHERE d.kind=_kind AND (_audience='all' OR d.audience=_audience)
 AND (_purpose='all' OR r.purpose=_purpose) AND position(lower(btrim(_query)) IN lower(r.title||' '||r.body))>0
 ORDER BY r.sort_order,COALESCE(d.published_at,d.updated_at) DESC,d.id LIMIT 20 OFFSET (_page-1)*20) q;
 RETURN jsonb_build_object('items',items,'total',total,'page',_page,'size',20);
END $$;
CREATE OR REPLACE FUNCTION public.support_list_documents(_kind text,_query text DEFAULT '',_page integer DEFAULT 1,_admin boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.support_list_documents_v2(_kind,_query,_page,_admin,CASE WHEN _admin THEN 'all' ELSE 'public' END,'all');
$$;

CREATE FUNCTION public.support_get_document_v2(_document_id uuid,_admin boolean DEFAULT false,_audience text DEFAULT 'public')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; r private.support_document_revisions; history jsonb:='[]';
BEGIN
 IF _document_id IS NULL OR _admin IS NULL OR _audience IS NULL OR _audience NOT IN ('public','counselor','all') THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 IF _admin THEN PERFORM private.support_require_admin();
 ELSIF _audience='counselor' THEN PERFORM private.support_require_internal_reader();
 ELSIF _audience<>'public' THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 SELECT * INTO d FROM private.support_documents WHERE id=_document_id;
 IF d.id IS NULL OR (NOT _admin AND (d.published_revision IS NULL OR d.audience<>_audience)) THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
 SELECT * INTO r FROM private.support_document_revisions WHERE document_id=d.id AND revision=CASE WHEN _admin THEN d.revision ELSE d.published_revision END;
 IF _admin THEN
 SELECT COALESCE(jsonb_agg(jsonb_build_object('revision',s.revision,'title',s.title,'body',s.body,'version',s.version,'recordedAt',s.recorded_at,
 'purpose',s.purpose,'action',s.action,'sortOrder',s.sort_order) ORDER BY s.revision DESC),'[]') INTO history
 FROM private.support_document_revisions s WHERE document_id=d.id;
 END IF;
 RETURN jsonb_build_object('document',private.support_document_json(d,r,_admin),'history',history);
END $$;
CREATE OR REPLACE FUNCTION public.support_get_document(_document_id uuid,_admin boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.support_get_document_v2(_document_id,_admin,CASE WHEN _admin THEN 'all' ELSE 'public' END);
$$;

CREATE FUNCTION private.support_write_document(_document_id uuid,_kind text,_category text,_title text,_body text,_version text,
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
 OR (_kind='policy' AND _category NOT IN ('terms','privacy','marketing','reviews','third_party','other')) THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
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
CREATE FUNCTION public.support_save_document_v2(_document_id uuid,_kind text,_category text,_title text,_body text,_version text,
 _expected_revision integer,_request_id uuid,_purpose text DEFAULT 'general',_action text DEFAULT 'none',_sort_order integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT private.support_write_document(_document_id,_kind,_category,_title,_body,_version,_expected_revision,_request_id,_purpose,_action,_sort_order,false);
$$;
CREATE OR REPLACE FUNCTION public.support_save_document(_document_id uuid,_kind text,_category text,_title text,_body text,_version text,_expected_revision integer,_request_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT private.support_write_document(_document_id,_kind,_category,_title,_body,_version,_expected_revision,_request_id,'general','none',0,true);
$$;

CREATE FUNCTION public.support_set_document_audience(_document_id uuid,_expected_revision integer,_expected_publication_revision integer,
 _expected_audience text,_audience text,_confirmed boolean,_reason text,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; payload jsonb; cached jsonb; result jsonb;
BEGIN
 PERFORM private.support_require_admin();
 IF _confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'SUPPORT_AUDIENCE_CONFIRM_REQUIRED'; END IF;
 IF _document_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _expected_publication_revision IS NULL OR _expected_publication_revision<0
 OR _expected_audience IS NULL OR _expected_audience NOT IN ('public','counselor') OR _audience IS NULL OR _audience NOT IN ('public','counselor')
 OR _reason IS NULL OR char_length(btrim(_reason)) NOT BETWEEN 1 AND 500 OR _reason !~ '[^[:space:]]' THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 payload:=jsonb_build_array(_document_id,_expected_revision,_expected_publication_revision,_expected_audience,_audience,_confirmed,btrim(_reason));
 cached:=private.support_cached_request(_request_id,'document_audience',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:publication',0));
 SELECT * INTO d FROM private.support_documents WHERE id=_document_id FOR UPDATE;
 IF d.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
 IF d.kind<>'faq' THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 IF d.revision<>_expected_revision OR d.publication_revision<>_expected_publication_revision OR d.audience<>_expected_audience THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
 IF d.audience=_audience THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
 UPDATE private.support_documents SET audience=_audience,publication_revision=publication_revision+1,updated_at=now() WHERE id=d.id;
 INSERT INTO private.support_events(document_id,actor_id,action,revision,previous_status,next_status,details)
 VALUES(d.id,auth.uid(),'document_audience_changed',d.revision,d.audience,_audience,jsonb_build_object('reason',btrim(_reason),'publicationRevision',d.publication_revision+1));
 result:=jsonb_build_object('documentId',d.id,'audience',_audience,'publicationRevision',d.publication_revision+1);
 RETURN private.support_finish_request(_request_id,'document_audience',payload,result);
END $$;

REVOKE ALL ON FUNCTION private.support_require_internal_reader(),
 private.support_write_document(uuid,text,text,text,text,text,integer,uuid,text,text,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.support_list_documents_v2(text,text,integer,boolean,text,text),
 public.support_get_document_v2(uuid,boolean,text),public.support_save_document_v2(uuid,text,text,text,text,text,integer,uuid,text,text,integer),
 public.support_set_document_audience(uuid,integer,integer,text,text,boolean,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.support_list_documents_v2(text,text,integer,boolean,text,text),public.support_get_document_v2(uuid,boolean,text) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.support_save_document_v2(uuid,text,text,text,text,text,integer,uuid,text,text,integer),
 public.support_set_document_audience(uuid,integer,integer,text,text,boolean,text,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
