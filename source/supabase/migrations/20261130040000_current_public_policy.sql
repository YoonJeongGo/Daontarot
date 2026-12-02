-- Stable public links resolve against the same published revision used by the policy library.
BEGIN;
CREATE FUNCTION public.support_current_public_policy(_category text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target uuid;
BEGIN
  IF _category IS NULL OR _category NOT IN ('terms','privacy','marketing') THEN RAISE EXCEPTION 'SUPPORT_INVALID'; END IF;
  SELECT id INTO target FROM private.support_documents
    WHERE kind='policy' AND category=_category AND audience='public' AND published_revision IS NOT NULL;
  IF target IS NULL THEN RETURN jsonb_build_object('document',NULL); END IF;
  RETURN jsonb_build_object('document',public.support_get_document_v2(target,false,'public')->'document');
END $$;
REVOKE ALL ON FUNCTION public.support_current_public_policy(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.support_current_public_policy(text) TO anon,authenticated;
COMMIT;
