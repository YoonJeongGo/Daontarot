BEGIN;
-- An editor opts a FAQ into the public screening guide by choosing its category.
-- Only the published revision is eligible. Applicant review data is never joined.
CREATE FUNCTION public.support_counselor_screening(_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF _page IS NULL OR _page NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  WITH published AS (
    SELECT d.id,r.title,r.body,r.revision,r.sort_order,d.published_at
    FROM private.support_documents d
    JOIN private.support_document_revisions r ON r.document_id=d.id AND r.revision=d.published_revision
    WHERE d.kind='faq' AND d.audience='public' AND d.category='상담사 심사 기준'
  ), part AS (
    SELECT * FROM published ORDER BY sort_order,published_at DESC,id LIMIT 10 OFFSET ((_page-1)*10)
  )
  SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id',id,'title',title,'body',body,'revision',revision) ORDER BY sort_order,published_at DESC,id)
    FROM part),'[]'::jsonb),'total',(SELECT count(*) FROM published),'size',10,'page',_page) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.support_counselor_screening(integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.support_counselor_screening(integer) TO anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
