-- Official Supabase API connections preload safeupdate. An unqualified UPDATE
-- in this shared trigger rejected review saves, consultation completion and
-- counselor visibility updates. Invalidate only the two supported cache keys.
-- Keep the original migration and the trigger's existing privilege boundary.
CREATE OR REPLACE FUNCTION private.invalidate_community_rankings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE private.community_rank_cache
  SET dirty = true
  WHERE kind IN ('hot', 'top');
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.invalidate_community_rankings()
FROM PUBLIC, anon, authenticated, service_role;
