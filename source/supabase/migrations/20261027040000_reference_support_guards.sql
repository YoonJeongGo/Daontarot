-- Additive follow-up to 20261027030000_reference_support.sql.
-- Preserve historical tickets/documents and reject stale publication changes.
BEGIN;

ALTER TABLE private.support_documents ADD COLUMN publication_revision integer NOT NULL DEFAULT 0
 CHECK (publication_revision>=0);

-- btrim alone misses tabs/newlines. Enforce all new writes at the table boundary;
-- NOT VALID preserves historical records rather than rewriting or deleting them.
ALTER TABLE private.support_tickets ADD CONSTRAINT support_tickets_subject_nonblank
 CHECK (subject ~ '[^[:space:]]') NOT VALID;
ALTER TABLE private.support_messages ADD CONSTRAINT support_messages_body_nonblank
 CHECK (body ~ '[^[:space:]]') NOT VALID;
ALTER TABLE private.support_documents ADD CONSTRAINT support_documents_category_nonblank
 CHECK (category ~ '[^[:space:]]') NOT VALID;
ALTER TABLE private.support_document_revisions ADD CONSTRAINT support_revision_title_nonblank
 CHECK (title ~ '[^[:space:]]') NOT VALID;
ALTER TABLE private.support_document_revisions ADD CONSTRAINT support_revision_body_nonblank
 CHECK (body ~ '[^[:space:]]') NOT VALID;
ALTER TABLE private.support_document_revisions ADD CONSTRAINT support_revision_version_nonblank
 CHECK (version ~ '[^[:space:]]') NOT VALID;

CREATE OR REPLACE FUNCTION public.support_create_ticket(_topic text,_subject text,_body text,_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE payload jsonb; cached jsonb; result jsonb; ticket_id uuid; staff boolean;
BEGIN
  PERFORM private.support_require_user();
  IF _topic IS NULL OR _topic NOT IN ('booking','account','error','onboarding','other')
    OR _subject IS NULL OR char_length(btrim(_subject)) NOT BETWEEN 1 AND 160
    OR _body IS NULL OR char_length(btrim(_body)) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_topic,btrim(_subject),btrim(_body));
  cached:=private.support_cached_request(_request_id,'ticket_create',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  staff:=private.has_role(auth.uid(),'admin');
  -- The same actor lock and limits as support_send_message count initial messages too.
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:actor:'||auth.uid()::text,0));
  IF (SELECT count(*) FROM private.support_tickets WHERE owner_id=auth.uid() AND created_at>now()-interval '1 hour')>=5
    OR (SELECT count(*) FROM private.support_messages WHERE author_id=auth.uid() AND created_at>now()-interval '1 hour') >= (CASE WHEN staff THEN 120 ELSE 30 END)
    THEN RAISE EXCEPTION 'SUPPORT_RATE_LIMIT'; END IF;
  INSERT INTO private.support_tickets(owner_id,topic,subject) VALUES(auth.uid(),_topic,btrim(_subject)) RETURNING id INTO ticket_id;
  INSERT INTO private.support_messages(ticket_id,author_id,author_role,body) VALUES(ticket_id,auth.uid(),'customer',btrim(_body));
  INSERT INTO private.support_events(ticket_id,actor_id,action,next_status) VALUES(ticket_id,auth.uid(),'ticket_created','open');
  result:=jsonb_build_object('ticketId',ticket_id,'page',1);
  RETURN private.support_finish_request(_request_id,'ticket_create',payload,result);
END $$;

CREATE OR REPLACE FUNCTION private.support_document_json(_document private.support_documents,_revision private.support_document_revisions,_admin boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',_document.id,'kind',_document.kind,'category',_document.category,
   'title',_revision.title,'body',_revision.body,'version',_revision.version,'revision',_revision.revision,
   'publishedRevision',_document.published_revision,'publishedAt',_document.published_at,
   'publicationRevision',_document.publication_revision,
   'recordedAt',_revision.recorded_at,'hasUnpublishedChanges',CASE WHEN _admin THEN _document.published_revision IS DISTINCT FROM _document.revision ELSE false END);
$$;

-- Deliberately remove the unsafe overload: callers must supply publication state.
-- Old idempotency records remain intact; a request with a changed payload is rejected.
DROP FUNCTION public.support_publish_document(uuid,integer,boolean,boolean,uuid);
CREATE FUNCTION public.support_publish_document(_document_id uuid,_expected_revision integer,_publish boolean,
 _policy_confirmed boolean,_request_id uuid,_expected_publication_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d private.support_documents; payload jsonb; cached jsonb; result jsonb; current_version text;
BEGIN
  PERFORM private.support_require_admin();
  IF _document_id IS NULL OR _expected_revision IS NULL OR _expected_revision<1 OR _publish IS NULL OR _policy_confirmed IS NULL
    OR _expected_publication_revision IS NULL OR _expected_publication_revision<0 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  payload:=jsonb_build_array(_document_id,_expected_revision,_publish,_policy_confirmed,_expected_publication_revision);
  cached:=private.support_cached_request(_request_id,'document_publish',payload); IF cached IS NOT NULL THEN RETURN cached; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('daon:support:publication',0));
  SELECT * INTO d FROM private.support_documents WHERE id=_document_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_NOT_FOUND'; END IF;
  IF d.revision<>_expected_revision OR d.publication_revision<>_expected_publication_revision THEN RAISE EXCEPTION 'SUPPORT_CONFLICT'; END IF;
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
    published_at=CASE WHEN _publish THEN now() ELSE NULL END,updated_at=now(),publication_revision=publication_revision+1
    WHERE id=d.id AND publication_revision=_expected_publication_revision;
  INSERT INTO private.support_events(document_id,actor_id,action,revision)
    VALUES(d.id,auth.uid(),CASE WHEN _publish THEN 'document_published' ELSE 'document_unpublished' END,d.revision);
  result:=jsonb_build_object('documentId',d.id,'published',_publish,'revision',d.revision,'publicationRevision',d.publication_revision+1);
  RETURN private.support_finish_request(_request_id,'document_publish',payload,result);
END $$;

REVOKE ALL ON FUNCTION private.support_document_json(private.support_documents,private.support_document_revisions,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.support_create_ticket(text,text,text,uuid),
 public.support_publish_document(uuid,integer,boolean,boolean,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.support_create_ticket(text,text,text,uuid),
 public.support_publish_document(uuid,integer,boolean,boolean,uuid,integer) TO authenticated;
COMMIT;
