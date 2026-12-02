-- REVIEW-ONLY until applied to an explicitly isolated Supabase environment.
-- No legacy profile/user_metadata is automatically promoted into Auth identity.
BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.kakao_oauth_requests (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  browser_hash text NOT NULL CHECK (browser_hash ~ '^[a-f0-9]{64}$'),
  redirect_path text NOT NULL CHECK (
    length(redirect_path) <= 2048 AND redirect_path LIKE '/%' AND redirect_path NOT LIKE '//%'
  ),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '10 minutes')
);
CREATE INDEX kakao_oauth_requests_expiry ON private.kakao_oauth_requests (expires_at);
ALTER TABLE private.kakao_oauth_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.kakao_oauth_requests FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.begin_kakao_oauth(
  p_state_hash text, p_browser_hash text, p_redirect_path text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, private
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'server_authentication_only' USING ERRCODE = '42501';
  END IF;
  DELETE FROM private.kakao_oauth_requests WHERE expires_at <= clock_timestamp();
  INSERT INTO private.kakao_oauth_requests (state_hash, browser_hash, redirect_path)
  VALUES (p_state_hash, p_browser_hash, p_redirect_path);
END;
$$;

CREATE FUNCTION public.consume_kakao_oauth(p_state_hash text, p_browser_hash text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, private
AS $$
DECLARE destination text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'server_authentication_only' USING ERRCODE = '42501';
  END IF;
  -- DELETE holds the row lock: only one concurrent caller can return a path.
  DELETE FROM private.kakao_oauth_requests
  WHERE state_hash = p_state_hash AND browser_hash = p_browser_hash
    AND expires_at > clock_timestamp()
  RETURNING redirect_path INTO destination;
  RETURN destination;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_kakao_oauth(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_kakao_oauth(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_kakao_oauth(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_kakao_oauth(text, text) TO service_role;

CREATE FUNCTION public.protect_kakao_profile_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.kakao_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.kakao_id IS DISTINCT FROM OLD.kakao_id) THEN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND NOT (auth.role() IS NULL AND current_user IN ('postgres', 'supabase_admin')) THEN
      RAISE EXCEPTION 'kakao_identity_is_server_managed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.protect_kakao_profile_identity() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER protect_kakao_profile_identity
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.protect_kakao_profile_identity();

COMMIT;
