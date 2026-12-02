-- 125: Report the current unavailable storage pipeline without granting writes.
-- No new credentials, role elevation or avatar object changes.
CREATE OR REPLACE FUNCTION public.avatar_upload_capability()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('available', false);
END;
$$;
REVOKE ALL ON FUNCTION public.avatar_upload_capability() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.avatar_upload_capability() TO authenticated;
